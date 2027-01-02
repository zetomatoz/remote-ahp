import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { generateKeyPair, SignJWT } from 'jose';
import { developer } from './gateway.mts';
import { attach } from './native/ingress.mts';

const config = { host: 'example.eastus2.cloudapp.azure.com', tenant: randomUUID(), apiId: randomUUID(), clientId: randomUUID() };
const alice = { ownerId: randomUUID() }, bob = { ownerId: randomUUID() };
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = async () => publicKey;
async function bearer(changes = {}, key = privateKey) {
    const now = Math.floor(Date.now() / 1000);
    return 'Bearer ' + await new SignJWT({
        iss: 'https://login.microsoftonline.com/' + config.tenant + '/v2.0',
        aud: config.apiId, ver: '2.0', tid: config.tenant, azp: config.clientId, oid: alice.ownerId,
        scp: 'Sandbox.Use', roles: ['Sandbox.Developer'], sub: 'opaque', iat: now, nbf: now, exp: now + 300, ...changes
    }).setProtectedHeader({ alg: 'RS256' }).sign(key);
}

test('delegated sign-in requires the expected issuer, client, scope and entitlement', async () => {
    const verify = developer(config, keys);
    assert.equal((await verify(await bearer())).ownerId, alice.ownerId);
    const wrongKey = await generateKeyPair('RS256');
    await assert.rejects(verify(await bearer({}, wrongKey.privateKey)));
    for (const change of [{ tid: config.clientId }, { azp: config.apiId }, { aud: config.clientId },
    { iss: 'https://example.org' }, { oid: undefined }, { roles: [] }, { scp: 'Other' },
    { exp: 1 }, { nbf: 4102444800 }, { ver: '1.0' }, { idtyp: 'app' }, { exp: undefined }])
        await assert.rejects(verify(await bearer(change)));
});

test('the connector keeps Entra and Agent Host credentials separate, denies model changes and blocks reflected handles',
    { timeout: 12000 }, async t => {
        const { createServer } = await import('node:http');
        const guest = new WebSocketServer({ host: '127.0.0.1', port: 0 }), server = createServer();
        const life = new AbortController();
        t.after(() => {
            life.abort();
            for (const ws of guest.clients) ws.terminate();
            guest.close();
            server.close();
        });
        await once(guest, 'listening');
        const token = randomBytes(32).toString('hex');
        let forwarded = 0;
        guest.on('connection', (socket, req) => {
            assert.ok(req.url === '/?tkn=' + token && !req.headers.authorization);
            socket.on('message', frame => {
                const { method } = JSON.parse(frame.toString());
                forwarded++;
                const result = method === 'echo' ? 'ok' : method === 'token' ? token : 'openshell:resolve:env:synthetic';
                socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
            });
        });
        const route = async () => ({ port: (guest.address() as { port: number }).port, signal: life.signal });
        const assigned = { host: config.host, ownerId: alice.ownerId };
        assert.throws(() => attach(server, assigned, developer(config, keys), route, 'invalid'));
        attach(server, assigned, developer(config, keys), route, token);
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const dial = (authorization: string) => new WebSocket('ws://127.0.0.1:' + (server.address() as { port: number }).port + '/ahp',
            { headers: { host: config.host, authorization } });
        await assert.rejects(once(dial(await bearer({ oid: bob.ownerId })), 'open'));
        for (const method of ['echo', 'authenticate', 'dispatchAction', 'token', 'reflect']) {
            const ws = dial(await bearer());
            await once(ws, 'open');
            const replies: string[] = [];
            ws.on('message', m => replies.push(m.toString()));
            const closed = once(ws, 'close');
            ws.send(JSON.stringify({ jsonrpc: '2.0', method, params: { action: { type: 'root/modelSourceRegisterRequested' } } },
                (k, v) => k === 'action' && method !== 'dispatchAction' ? undefined : v));
            if (method === 'echo') { await once(ws, 'message'); ws.close(); }
            await closed;
            assert.equal(replies.length, method === 'echo' ? 1 : 0);
        }
        assert.equal(forwarded, 3);
    });
