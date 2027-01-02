import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { status, type Client } from '@grpc/grpc-js';
import { calls } from './cluster-rpc.mts';
import { intentLabel, uuid } from './first-use.mts';
import { bootstrap } from './native/bootstrap.mts';
import { key, path, provider } from './native/renewal.mts';
import { wire } from './native/wire.mts';

const dest = { host: 'model.invalid', port: 443, binary: '/tmp/copilot' };
const workspace = 'ahp-12345678';

// Exercise the serialized gRPC boundary. Provider reads deliberately omit the credential.
function gateway() {
    const intent = randomUUID(), id = randomUUID();
    const state = {
        profile: undefined as Record<string, any> | undefined,
        provider: undefined as Record<string, any> | undefined,
        stable: true, valid: true, imported: true, failBefore: '', failAfter: ''
    };
    const writes: { method: string; requestId: string; digest: string }[] = [];
    function makeUnaryRequest(url: string, encode: (data: object) => Buffer, decode: (b: Buffer) => object, data: object,
        _opts: object, callback: (error: unknown, result?: object) => void) {
        const method = url.slice('/openshell.v1.OpenShell/'.length);
        const bytes = encode(data);
        const request = (type: string) => {
            const req = wire(type).decode(bytes);
            assert.deepEqual(req.workspaceScope, { workspace });
            return req;
        };
        const reply = (type: string, result: object) => callback(null, decode(wire(type).encode(result)));
        const fail = (code = status.UNAVAILABLE) => callback({ code, details: 'upstream private detail' });
        if (method === 'GetProvider' || method === 'GetProviderProfile') {
            if (state.failBefore === method) return fail(status.PERMISSION_DENIED);
            if (method === 'GetProvider') {
                assert.equal(request('Lookup').name, provider);
                return state.provider ? reply('ProviderResult', { provider: state.provider }) : fail(status.NOT_FOUND);
            }
            assert.equal(request('ProfileLookup').id, provider);
            return state.profile ? reply('Item', { profile: wire('Profile').encode(state.profile) }) : fail(status.NOT_FOUND);
        }
        if (method === 'LintProviderProfiles') {
            assert.equal(request('Lint').profiles.length, 1);
            return reply('LintResult', { valid: state.valid, supportsStablePlaceholder: state.stable });
        }
        assert.ok(method === 'ImportProviderProfiles' || method === 'CreateProvider');
        const req = request(method === 'CreateProvider' ? 'CreateProvider' : 'ImportProfiles');
        assert.ok(uuid.test(req.requestId));
        writes.push({ method, requestId: req.requestId, digest: createHash('sha256').update(bytes).digest('hex') });
        if (state.failBefore === method) return fail();
        if (method === 'ImportProviderProfiles') {
            assert.equal(state.profile, undefined);
            const profile = wire('Profile').decode(req.profiles[0].profile);
            if (state.imported) state.profile = { ...profile, source: 'user', scope: 'workspace', resourceVersion: '1' };
            return state.failAfter === method ? fail() : reply('Imported', { imported: state.imported });
        }
        assert.equal(state.provider, undefined);
        const { credentials, ...p } = req.provider;
        assert.deepEqual(Object.keys(credentials), [key]);
        assert.ok(/^inactive-[0-9a-f]{64}$/.test(credentials[key]));
        state.provider = { ...p, metadata: { ...p.metadata, id, resourceVersion: '1' } };
        return state.failAfter === method ? fail() : reply('ProviderResult', { provider: state.provider });
    }
    const client = { unary: calls({ makeUnaryRequest } as unknown as Client) };
    return { id, state, writes, client, intent, run: () => bootstrap(client, workspace, dest, intent) };
}

test('creates only the approved workspace profile and an inert provider with stable placeholder', async () => {
    const { id, state, writes, run } = gateway();
    assert.deepEqual(await run(), { providerId: id, profileVersion: '1' });
    assert.deepEqual(state.profile?.credentials, [{
        name: 'access_token', envVars: [key], required: true,
        authStyle: 'bearer', headerName: 'Authorization', stablePlaceholder: true
    }]);
    assert.deepEqual(state.profile?.endpoints, [{
        host: dest.host, port: dest.port, path, protocol: 'rest',
        enforcement: 1, rules: [{ allow: { method: 'POST', path } }]
    }]);
    assert.deepEqual(state.profile?.binaries, [{ path: dest.binary }]);
    assert.equal(state.provider?.metadata.labels[intentLabel], writes[1].requestId);
    assert.notEqual(writes[0].requestId, writes[1].requestId);
    await run();
    assert.deepEqual(writes.map(w => w.method), ['ImportProviderProfiles', 'CreateProvider']);
});

test('reconciles lost replies by readback and keeps the same request if never admitted', async () => {
    for (const method of ['ImportProviderProfiles', 'CreateProvider']) {
        for (const fault of ['failAfter', 'failBefore'] as const) {
            const { id, state, writes, run } = gateway();
            state[fault] = method;
            await assert.rejects(run(), { message: 'OpenShell RPC unavailable' });
            state[fault] = '';
            assert.deepEqual(await run(), { providerId: id, profileVersion: '1' });
            const attempts = writes.filter(w => w.method === method);
            assert.equal(attempts.length, fault === 'failBefore' ? 2 : 1);
            assert.deepEqual(attempts[0], attempts.at(-1));
        }
    }
});

test('no profile import after unavailable lookup, failed lint or unsupported stable placeholders', async () => {
    for (const fault of [{ failBefore: 'GetProviderProfile' }, { failBefore: 'GetProvider' }, { valid: false }, { stable: false }]) {
        const { state, run, writes } = gateway();
        Object.assign(state, fault);
        await assert.rejects(run());
        assert.equal(writes.length, 0);
    }
    const { state, run, writes } = gateway();
    state.imported = false;
    await assert.rejects(run(), /import unconfirmed/);
    assert.equal(writes.length, 1);
});

test('refuses stale, foreign, missing or changed resources without overwriting them', async () => {
    const { state, run, writes, client, intent } = gateway();
    await assert.rejects(bootstrap(client, 'default', dest, intent));
    await assert.rejects(bootstrap(client, workspace, dest, ''));
    await run();
    await assert.rejects(bootstrap(client, workspace, dest, randomUUID()), /profile/);
    await assert.rejects(bootstrap(client, workspace, { ...dest, host: 'other.invalid' }, intent), /profile/);
    const original = state.provider!;
    for (const patch of [{ labels: {} }, { resourceVersion: '2' }, { workspace: 'another' }]) {
        state.provider = { ...original, metadata: { ...original.metadata, ...patch } };
        await assert.rejects(run(), /provider/);
    }
    state.provider = { ...original, config: { extra: 'invalid' } };
    await assert.rejects(run(), /provider/);
    state.provider = original;
    state.profile = undefined;
    await assert.rejects(run(), /existing provider/);
    assert.equal(writes.length, 2);
});
