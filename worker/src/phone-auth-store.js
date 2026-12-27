import { normalizeEmail, normalizePhoneKey, phoneVariants } from './phone-normalize.js';

const WINDOW_MS = 10 * 60 * 1000;

export function createPhoneAuthStore(db, { now = () => Date.now() } = {}) {
    let schemaReady = false;

    async function ensureSchema() {
        if (!db || schemaReady) return;
        await db.prepare(`CREATE TABLE IF NOT EXISTS auth_phone_index (
          phone_key TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          uid TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL
        )`).run();
        await db.prepare('CREATE INDEX IF NOT EXISTS idx_auth_phone_index_uid ON auth_phone_index (uid)').run();
        await db.prepare(`CREATE TABLE IF NOT EXISTS auth_phone_rate (
          key TEXT PRIMARY KEY,
          window_start INTEGER NOT NULL,
          hits INTEGER NOT NULL
        )`).run();
        schemaReady = true;
    }

    async function getByPhone(phoneKey) {
        if (!db) return null;
        await ensureSchema();
        const row = await db.prepare(
            'SELECT phone_key, email, uid, source, updated_at FROM auth_phone_index WHERE phone_key = ?'
        ).bind(phoneKey).first();
        if (!row?.email) return null;
        return {
            phoneKey: row.phone_key,
            email: normalizeEmail(row.email),
            uid: String(row.uid || ''),
            source: String(row.source || ''),
            updatedAt: Number(row.updated_at) || 0,
        };
    }

    async function upsert({ phoneKey, email, uid = '', source = '' }) {
        if (!db) return false;
        const mail = normalizeEmail(email);
        if (!phoneKey || !mail) return false;
        await ensureSchema();
        const existing = await getByPhone(phoneKey);
        if (existing?.uid && uid && existing.uid !== uid) return false;
        await db.prepare(`INSERT INTO auth_phone_index (phone_key, email, uid, source, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(phone_key) DO UPDATE SET
            email = excluded.email,
            uid = CASE WHEN excluded.uid != '' THEN excluded.uid ELSE auth_phone_index.uid END,
            source = excluded.source,
            updated_at = excluded.updated_at
          WHERE auth_phone_index.uid = '' OR excluded.uid = '' OR auth_phone_index.uid = excluded.uid
        `).bind(phoneKey, mail, String(uid || ''), String(source || ''), now()).run();
        return true;
    }

    async function findVerificationByPhone(phoneKey) {
        if (!db) return null;
        const variants = phoneVariants(phoneKey);
        if (!variants.length) return null;
        try {
            const placeholders = variants.map(() => '?').join(', ');
            const rows = await db.prepare(
                `SELECT uid, email, phone FROM verifications WHERE phone IN (${placeholders}) LIMIT 5`
            ).bind(...variants).all();
            const list = rows?.results || [];
            const emails = [...new Set(list.map((r) => normalizeEmail(r.email)).filter(Boolean))];
            if (emails.length !== 1) return null;
            const match = list.find((r) => normalizeEmail(r.email) === emails[0]);
            return { email: emails[0], uid: String(match?.uid || ''), source: 'verifications' };
        } catch (_) {
            return null;
        }
    }

    async function findVerificationByUid(uid) {
        if (!db || !uid) return null;
        try {
            const row = await db.prepare(
                'SELECT uid, email, phone FROM verifications WHERE uid = ?'
            ).bind(uid).first();
            if (!row) return null;
            return {
                uid: String(row.uid || ''),
                email: normalizeEmail(row.email),
                phoneKey: normalizePhoneKey(row.phone),
            };
        } catch (_) {
            return null;
        }
    }

    async function rateHit(key, max, windowMs = WINDOW_MS) {
        if (!db) return true;
        await ensureSchema();
        const ts = now();
        const windowStart = ts - (ts % windowMs);
        const row = await db.prepare(
            'SELECT window_start, hits FROM auth_phone_rate WHERE key = ?'
        ).bind(key).first();
        let hits = 1;
        if (row && Number(row.window_start) === windowStart) hits = Number(row.hits || 0) + 1;
        await db.prepare(`INSERT INTO auth_phone_rate (key, window_start, hits) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, hits = excluded.hits
        `).bind(key, windowStart, hits).run();
        if (Math.random() < 0.02) {
            await db.prepare('DELETE FROM auth_phone_rate WHERE window_start < ?').bind(windowStart - windowMs).run().catch(() => {});
        }
        return hits <= max;
    }

    return {
        ensureSchema,
        getByPhone,
        upsert,
        findVerificationByPhone,
        findVerificationByUid,
        rateHit,
    };
}

export function createMemoryRateLimiter({ now = () => Date.now(), windowMs = WINDOW_MS } = {}) {
    const hits = new Map();
    return function hit(key, max) {
        const ts = now();
        const arr = (hits.get(key) || []).filter((t) => ts - t < windowMs);
        arr.push(ts);
        hits.set(key, arr);
        if (hits.size > 5000) hits.clear();
        return arr.length <= max;
    };
}
