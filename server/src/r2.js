'use strict';

const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function createR2({ accountId, accessKeyId, secretAccessKey }) {
    const client = new S3Client({
        region: 'auto',
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId, secretAccessKey },
        forcePathStyle: true,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
    });

    async function presignUpload({ bucket, key, contentType, contentLength, expiresIn }) {
        const input = { Bucket: bucket, Key: key, ContentLength: contentLength };
        const options = { expiresIn };
        if (contentType) {
            input.ContentType = contentType;
            // Sin esto el SDK no firma Content-Type y el cliente podría subir otro tipo.
            options.signableHeaders = new Set(['content-type']);
        }
        const uploadUrl = await getSignedUrl(client, new PutObjectCommand(input), options);
        const headers = {};
        if (contentType) headers['Content-Type'] = contentType;
        return { uploadUrl, headers };
    }

    async function presignRead({ bucket, key, expiresIn }) {
        const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });
        return { url };
    }

    async function deleteObject({ bucket, key }) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    }

    return { presignUpload, presignRead, deleteObject };
}

module.exports = { createR2 };
