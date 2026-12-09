import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerificationStore } from '../src/verification-store.js';
import { createVerificationHttp } from '../src/verification-http.js';
import { JOSUE_UID, resolveVerificationStaff } from '../src/verification-access.js';

function memoryDb() {
    const rows = new Map();
    const staff = new Map();
    function rowOf(uid) {
        return rows.get(uid) || null;
    }
    function exec(sql, args) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q.startsWith('SELECT created_at')) return rowOf(args[0]);
        if (q.startsWith('SELECT role FROM staff_allow')) {
            const [uid, email] = args;
            return [...staff.values()].find((s) => s.uid === uid || s.email === email) || null;
        }
        if (q.startsWith('INSERT INTO verifications')) {
            const [uid, name, phone, email, role, status, payload, reviewer, note, reviewed, created, updated] = args;
            rows.set(uid, {
                uid, name, phone, email, role,
                approval_status: status, payload,
                reviewer_uid: reviewer, reviewer_note: note, reviewed_at: reviewed,
                created_at: created, updated_at: updated,
            });
            return { meta: { changes: 1 } };
        }
        if (q.includes('WHERE uid = ?') && q.startsWith('SELECT uid')) return rowOf(args[0]);
        if (q.includes("approval_status IN")) {
            const list = [...rows.values()].filter((r) => r.approval_status === 'pending' || r.approval_status === 'rejected');
            return { results: list };
        }
        if (q.includes("approval_status = 'pending'")) {
            return { results: [...rows.values()].filter((r) => r.approval_status === 'pending') };
        }
        if (q.includes('ORDER BY updated_at DESC LIMIT 200') && !q.includes('WHERE')) {
            return { results: [...rows.values()] };
        }
        throw new Error(`sql no previsto: ${q}`);
    }
    return {
        staff,
        prepare(sql) {
            return {
                bind(...args) {
                    return {
                        run: async () => exec(sql, args),
                        first: async () => exec(sql, args),
                        all: async () => exec(sql, args),
                    };
                },
            };
        },
    };
}

test('el usuario no se aprueba solo; Josué sí, sin leer Firestore', async () => {
    const db = memoryDb();
    const store = createVerificationStore(db, { now: () => 1000 });
    const pax = { uid: 'pax', staff: false };
    const saved = await store.submit(pax, {
        name: 'Ana', role: 'client', approvalStatus: 'approved', photo: 'https://r2/a.jpg',
        identityVerificationSubmitted: true,
    });
    assert.equal(saved.approvalStatus, 'pending');
    assert.equal(saved.photo, 'https://r2/a.jpg');

    const josue = { uid: JOSUE_UID, email: 'josuesoza0513@gmail.com', staff: true };
    const access = await resolveVerificationStaff(db, josue);
    assert.equal(access.staff, true);
    assert.equal(access.source, 'josue-uid');

    const approved = await store.decide(josue, 'pax', 'approved', 'identidad ok');
    assert.equal(approved.approvalStatus, 'approved');
    assert.equal(approved.verified, true);
    assert.equal((await store.list('pending')).length, 0);
    assert.equal((await store.list('all'))[0].reviewerNote, 'identidad ok');
    await assert.rejects(() => store.decide(pax, 'pax', 'approved', ''), (err) => err.status === 403);
});

test('HTTP: supervisión lista y un pasajero no', async () => {
    const db = memoryDb();
    const store = createVerificationStore(db, { now: () => 5 });
    const http = createVerificationHttp({
        db,
        store,
        verifyIdToken: async (token) => {
            if (token === 'josue') return { uid: JOSUE_UID, email: 'josuesoza0513@gmail.com', role: '' };
            if (token === 'ana') return { uid: 'ana', email: 'ana@x.com', role: '' };
            throw new Error('bad');
        },
    });
    const cors = new Headers();
    const anon = await http(new Request('https://w/v1/verifications', { method: 'POST', body: '{}' }), cors, '/v1/verifications');
    assert.equal(anon.status, 401);
    const created = await http(new Request('https://w/v1/verifications', {
        method: 'POST',
        headers: { authorization: 'Bearer ana' },
        body: JSON.stringify({ record: { name: 'Ana', role: 'driver', approvalStatus: 'approved' } }),
    }), cors, '/v1/verifications');
    assert.equal(created.status, 200);
    assert.equal((await created.json()).record.approvalStatus, 'pending');
    const denied = await http(new Request('https://w/v1/verifications?bucket=pending', {
        headers: { authorization: 'Bearer ana' },
    }), cors, '/v1/verifications');
    assert.equal(denied.status, 403);
    const listed = await http(new Request('https://w/v1/verifications?bucket=pending', {
        headers: { authorization: 'Bearer josue' },
    }), cors, '/v1/verifications');
    assert.equal((await listed.json()).records.length, 1);
    const decision = await http(new Request('https://w/v1/verifications/ana/decision', {
        method: 'POST',
        headers: { authorization: 'Bearer josue' },
        body: JSON.stringify({ status: 'rejected', note: 'foto borrosa' }),
    }), cors, '/v1/verifications/ana/decision');
    assert.equal((await decision.json()).record.approvalStatus, 'rejected');
    const mine = await http(new Request('https://w/v1/verifications/me', {
        headers: { authorization: 'Bearer ana' },
    }), cors, '/v1/verifications/me');
    assert.equal((await mine.json()).record.approvalStatus, 'rejected');
});
