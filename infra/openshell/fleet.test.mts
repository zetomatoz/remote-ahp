import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { generateKeyPair, SignJWT } from 'jose';
import { allocate, claims, validate, prepareWorkspace, type Store, type Fleet, type WorkspaceOps } from './fleet.mts';
import { intake } from './fleet-router.mts';

test('fleet only accepts the exact Azure DNS pattern and distinct identities', () => {
    const { config } = fixture();
    validate({ ...config, host: 'test.westeurope.cloudapp.azure.com' });
    for (const host of [config.host + '.evil.example', 'test..cloudapp.azure.com', '-test.eastus2.cloudapp.azure.com',
    'https://' + config.host, config.host + ':443']) assert.throws(() => validate({ ...config, host }));
    assert.throws(() => validate({ ...config, tenant: config.apiId }));
    assert.throws(() => validate({ ...config, claimsUid: config.capacity[0].principal }));
});

function fixture() {
    const config: Fleet = {
        tenant: id(), apiId: id(), clientId: id(),
        claimsUid: id(), host: 'example.eastus2.cloudapp.azure.com',
        capacity: ['aaaabbbb', '1234abcd', 'ffff0000'].map(key => ({ key, journalUid: id(), principal: id() }))
    };
    validate(config);
    const data: Record<string, string> = {};
    let version = 1;
    const store: Store = {
        async read() { return { uid: config.claimsUid, version: String(version), data: { ...data } }; },
        async reserve(expected, c) {
            if (expected !== String(version)) return false;
            version++; data[c.owner] = JSON.stringify(c); return true;
        }
    };
    return { store, config, data };
}

test('concurrent authorized sign-ins converge by tenant and object ID and never overbook', async () => {
    const { store, config, data } = fixture();
    const people = [id(), id(), id()];
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => allocate(config, store, people[i % 3], 'POST')));
    assert.equal(new Set(results).size, 3);
    for (const [i, p] of people.entries()) {
        assert.ok(results.every((v, j) => j % 3 !== i || v === results[i]));
        assert.equal(await allocate(config, store, p, 'select'), results[i]);
    }
    assert.equal(await allocate(config, store, id(), 'POST'), 'full');
    assert.equal(Object.keys(data).length, 3);
});

test('stale identities, replacement ledger, malformed or duplicate ownership fail closed', async () => {
    const { store, config, data } = fixture();
    const a = id(), b = id();
    await allocate(config, store, a, 'POST');
    const c = JSON.parse(data[a]);
    const record = await store.read();
    assert.throws(() => claims(config, { ...record, uid: id() }));
    for (const change of [{ owner: b }, { principal: id() }, { key: 'unknown' }, { tenant: id() }, { journalUid: id() }, { intent: 'bad' }]) {
        data[a] = JSON.stringify({ ...c, ...change });
        await assert.rejects(allocate(config, store, a, 'select'));
    }
    data[a] = JSON.stringify(c); data[b] = JSON.stringify({ ...c, owner: b });
    await assert.rejects(allocate(config, store, b, 'POST'));
});

test('an uncertain workspace create or member assignment is reconciled by inspection only', async () => {
    const { config, data, store } = fixture();
    const owner = id();
    await allocate(config, store, owner, 'POST');
    const c = JSON.parse(data[owner]);
    const ws = { id: id(), name: 'ahp-' + c.key, labels: { 'ahp-claim': c.intent } };
    let phase = 'free', creates = 0, admits = 0;
    let found: typeof ws | undefined;
    const members: { principalSubject: string; role: number }[] = [];
    const ops: WorkspaceOps = {
        async inspect() { return found; },
        async create() { creates++; throw Error(); },
        async members() { return members; },
        async admit() { admits++; throw Error(); },
        async mark(before, after) { assert.equal(phase, before); phase = after; }
    };
    const run = (wid?: string) => prepareWorkspace(c, phase, wid, ops);
    await assert.rejects(run());
    await assert.rejects(run());
    found = { ...ws, labels: { 'ahp-claim': id() } };
    await assert.rejects(run());
    found = ws;
    await assert.rejects(run());
    await assert.rejects(run(ws.id));
    members.push({ principalSubject: c.principal, role: 2 });
    await assert.rejects(run(ws.id));
    members[0].role = 1;
    await assert.rejects(run(id()));
    await run(ws.id);
    assert.deepEqual([phase, creates, admits], ['empty', 1, 1]);
});

test('the Entra endpoint ignores route hints and only authorized explicit POST allocates', async t => {
    const { config, store, data } = fixture();
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const oid = id(), now = Math.floor(Date.now() / 1000);
    const server = createServer(intake(config, store, async () => publicKey));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening'); t.after(() => server.close());
    const { request } = await import('node:http');
    async function send(method: string, path: string, changes: Record<string, unknown> = {}) {
        const token = await new SignJWT({
            iss: 'https://login.microsoftonline.com/' + config.tenant + '/v2.0', aud: config.apiId,
            sub: 'user', ver: '2.0', iat: now, nbf: now, exp: now + 120, tid: config.tenant, azp: config.clientId, oid,
            scp: 'Sandbox.Use', roles: ['Sandbox.Developer'], ...changes
        }).setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
        return new Promise<number | string>((resolve, reject) => {
            const req = request({
                method, path, host: '127.0.0.1', port: (server.address() as import('node:net').AddressInfo).port,
                headers: { host: config.host, authorization: 'Bearer ' + token, 'x-ahp-route': 'original' }
            }, res => {
                res.resume(); resolve(String(res.headers['x-ahp-route'] ?? res.statusCode));
            });
            req.on('error', reject); req.end();
        });
    }
    const path = '/v1/me/sandbox';
    assert.equal(await send('GET', '/select'), 'unassigned');
    assert.equal(await send('GET', path), '409');
    for (const changes of [{ roles: [] }, { azp: id() }, { tid: id() }, { scp: 'Other' }, { aud: id() }, { idtyp: 'app' }, { exp: 1 }])
        assert.equal(await send('POST', path, changes), '403');
    assert.equal(await send('POST', path + '?owner=other'), '403');
    assert.deepEqual(data, {});
    assert.equal(await send('POST', path), '202');
    assert.equal(await send('GET', '/select'), 'worker-aaaabbbb');
    assert.deepEqual(Object.keys(data), [oid]);
});
