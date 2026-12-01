/**
 * Firma SigV4 para la API S3 de R2.
 *
 * aws4fetch deja fuera content-type y content-length (los marca como no firmables)
 * salvo con allHeaders, y luego arma un Request con Content-Length. En Workers esa
 * cabecera está prohibida y el Request falla. Aquí la firma se calcula con
 * WebCrypto, sin poner Content-Length en un Headers. El resultado coincide con
 * aws4fetch({ allHeaders: true }) — el test lo compara.
 *
 * El PUT queda atado al Content-Type y al Content-Length. El cuerpo va como
 * UNSIGNED-PAYLOAD para que el navegador pueda subir los bytes.
 */

const encoder = new TextEncoder();

function encodeRfc3986(value) {
    return value.replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function buf2hex(buffer) {
    const bytes = new Uint8Array(buffer);
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
    return out;
}

function amzDate(now) {
    return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function canonicalUri(bucket, key) {
    const pathname = `/${bucket}/${key}`;
    const decoded = decodeURIComponent(pathname);
    return encodeRfc3986(encodeURIComponent(decoded).replace(/%2F/g, '/'));
}

function canonicalQuery(pairs) {
    return pairs
        .map(([k, v]) => [encodeRfc3986(encodeURIComponent(k)), encodeRfc3986(encodeURIComponent(v))])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
        .map(([k, v]) => `${k}=${v}`)
        .join('&');
}

async function sha256Hex(text) {
    return buf2hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function hmac(key, data) {
    const cryptoKey = await crypto.subtle.importKey(
        'raw',
        typeof key === 'string' ? encoder.encode(key) : key,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data));
}

async function signingKey(secret, date) {
    let key = await hmac(`AWS4${secret}`, date);
    key = await hmac(key, 'auto');
    key = await hmac(key, 's3');
    return hmac(key, 'aws4_request');
}

/**
 * @param {{ method: string, accountId: string, bucket: string, key: string, accessKeyId: string, secretAccessKey: string, expiresIn: number, contentType?: string, contentLength?: number, now?: Date }} opts
 */
export async function presignUrl(opts) {
    const now = opts.now || new Date();
    const datetime = amzDate(now);
    const date = datetime.slice(0, 8);
    const host = `${opts.accountId}.r2.cloudflarestorage.com`;
    const uri = canonicalUri(opts.bucket, opts.key);
    const headerList = [['host', host]];
    if (opts.contentType) headerList.push(['content-type', opts.contentType]);
    if (opts.contentLength != null) headerList.push(['content-length', String(opts.contentLength)]);
    headerList.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const signedHeaders = headerList.map(([name]) => name).join(';');
    const canonicalHeaders = headerList.map(([name, value]) => `${name}:${value}`).join('\n');
    const credential = `${opts.accessKeyId}/${date}/auto/s3/aws4_request`;
    const query = canonicalQuery([
        ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
        ['X-Amz-Credential', credential],
        ['X-Amz-Date', datetime],
        ['X-Amz-Expires', String(opts.expiresIn)],
        ['X-Amz-SignedHeaders', signedHeaders],
    ]);
    const canonical = [
        opts.method.toUpperCase(),
        uri,
        query,
        `${canonicalHeaders}\n`,
        signedHeaders,
        'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = [
        'AWS4-HMAC-SHA256',
        datetime,
        `${date}/auto/s3/aws4_request`,
        await sha256Hex(canonical),
    ].join('\n');
    const signature = buf2hex(await hmac(await signingKey(opts.secretAccessKey, date), stringToSign));
    return {
        url: `https://${host}${uri}?${query}&X-Amz-Signature=${signature}`,
        signedHeaders,
    };
}

async function headerAuth(opts) {
    const now = opts.now || new Date();
    const datetime = amzDate(now);
    const date = datetime.slice(0, 8);
    const host = `${opts.accountId}.r2.cloudflarestorage.com`;
    const uri = canonicalUri(opts.bucket, opts.key);
    const headerList = [
        ['host', host],
        ['x-amz-content-sha256', 'UNSIGNED-PAYLOAD'],
        ['x-amz-date', datetime],
    ].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const signedHeaders = headerList.map(([name]) => name).join(';');
    const canonicalHeaders = headerList.map(([name, value]) => `${name}:${value}`).join('\n');
    const credential = `${opts.accessKeyId}/${date}/auto/s3/aws4_request`;
    const canonical = [
        opts.method.toUpperCase(),
        uri,
        '',
        `${canonicalHeaders}\n`,
        signedHeaders,
        'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = [
        'AWS4-HMAC-SHA256',
        datetime,
        `${date}/auto/s3/aws4_request`,
        await sha256Hex(canonical),
    ].join('\n');
    const signature = buf2hex(await hmac(await signingKey(opts.secretAccessKey, date), stringToSign));
    const authorization = `AWS4-HMAC-SHA256 Credential=${credential}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return { datetime, authorization, uri, host };
}

export function createR2({ accountId, accessKeyId, secretAccessKey }) {
    const base = { accountId, accessKeyId, secretAccessKey };
    return {
        async presignUpload({ bucket, key, contentType, contentLength, expiresIn }) {
            const signed = await presignUrl({
                ...base,
                method: 'PUT',
                bucket,
                key,
                expiresIn,
                contentType: contentType || undefined,
                contentLength,
            });
            const headers = {};
            if (contentType) headers['Content-Type'] = contentType;
            return { uploadUrl: signed.url, headers };
        },
        async presignRead({ bucket, key, expiresIn }) {
            const signed = await presignUrl({ ...base, method: 'GET', bucket, key, expiresIn });
            return { url: signed.url };
        },
        async deleteObject({ bucket, key, fetchImpl = fetch }) {
            const auth = await headerAuth({ ...base, method: 'DELETE', bucket, key });
            const res = await fetchImpl(`https://${auth.host}${auth.uri}`, {
                method: 'DELETE',
                headers: {
                    Authorization: auth.authorization,
                    'x-amz-date': auth.datetime,
                    'x-amz-content-sha256': 'UNSIGNED-PAYLOAD',
                },
            });
            if (!res.ok && res.status !== 404) throw new Error('No se pudo borrar el archivo.');
        },
    };
}
