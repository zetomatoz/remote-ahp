import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { checkInstallation, key, nowSeconds, path, provider, renewal, type Call, type Target } from './native/renewal.mts';
import { wire } from './native/wire.mts';
import { exchangeFoundry } from './native/entra.mts';

const destination = { host: 'model.invalid', port: 443, binary: '/tmp/copilot' };
const allow = async () => { };
function workspace(name: string) {
    const target: Target = {
        workspace: name, sandbox: 'personal', sandboxId: randomUUID(), providerId: randomUUID(),
        attachmentEpoch: randomUUID(), profileVersion: '2', policyHash: 'a'.repeat(64)
    };
    return { target, version: 1, expires: 0, reads: 0, activations: 0 };
}

// Only the gateway state survives a provisioner restart. No credential values in the read model.
function fixture() {
    const a = workspace('alice'), b = workspace('bob');
    const state = { now: 1000, issues: 0, unavailable: false };
    const profile = {
        id: provider, category: 1, source: 'user', scope: 'workspace', resourceVersion: '2',
        credentials: [{
            name: 'access_token', envVars: [key], required: true, stablePlaceholder: true,
            authStyle: 'bearer', headerName: 'Authorization'
        }],
        endpoints: [{
            host: destination.host, port: 443, path, protocol: 'rest', enforcement: 1,
            rules: [{ allow: { method: 'POST', path } }]
        }],
        binaries: [{ path: destination.binary }]
    };
    const issue = async () => {
        state.issues++;
        if (state.unavailable) throw Error('sensitive upstream detail');
        return { value: 'synthetic-' + state.issues, expires: state.now + 100 };
    };
    const call: Call = async (method, req: any) => {
        const workspace = req.workspaceScope.workspace;
        const site = [a, b].find(s => s.target.workspace === workspace);
        assert.ok(site);
        const { sandbox, sandboxId, providerId, policyHash, attachmentEpoch } = site.target;
        const metadata = () => ({ id: providerId, name: provider, workspace, resourceVersion: String(site.version) });
        const read = () => ({
            metadata: metadata(), type: provider, profileWorkspace: workspace,
            credentialExpirationTimes: site.expires ? { [key]: { seconds: String(site.expires) } } : {}
        });
        const receipt = () => ({
            workspace, provider, receiptId: 'receipt-' + site.version, mutationId: 'update-' + site.version, kind: 3,
            desired: {
                sandbox, sandboxId, providerId, policyHash, attachmentEpoch, configRevision: '4',
                providerResourceVersion: String(site.version), providerEnvRevision: String(site.version)
            }
        });
        switch (method) {
            case 'GetProvider':
                site.reads++;
                assert.equal(req.name, provider);
                return { provider: read() };
            case 'GetProviderProfile':
                assert.equal(req.id, provider);
                return { profile: wire('Profile').encode(profile) };
            case 'UpdateProvider': {
                const update = wire('Update').decode(wire('Update').encode(req));
                assert.deepEqual(update.provider.metadata, metadata());
                assert.ok(update.provider.credentials[key] === 'synthetic-' + state.issues);
                site.expires = Number(update.credentialExpirationTimes[key].seconds);
                site.version++;
                const r = receipt();
                const result = wire('ProviderResult');
                return result.decode(result.encode({ provider: read(), targetReceipts: [r], mutationId: r.mutationId }));
            }
            case 'GetSandboxProviderStatus': {
                const r = receipt();
                if (req.receiptId) {
                    assert.equal(req.receiptId, r.receiptId);
                    site.activations++;
                }
                if (site.expires && site.expires <= state.now) return { status: { receipt: r, state: 4, reason: 13 } };
                return {
                    status: {
                        receipt: r, state: 3, networkInstanceId: 'network', observed: {
                            ...r.desired,
                            sessionId: 'session', processInstanceId: 'process', credentialsInstalled: true,
                            policyActive: true, launchEnvironmentInstalled: true
                        }
                    }
                };
            }
        }
    };
    const start = (rpc = call) => renewal(rpc, destination, issue, 20, () => state.now);
    return { a, b, state, call, profile, start };
}

test('connector waits across a renewal race but rejects wrong, expired and uninstalled credentials', async () => {
    const { a, call } = fixture();
    await assert.rejects(checkInstallation(call, a.target));
    a.expires = nowSeconds() + 120;
    let polls = 0;
    await checkInstallation(async (method, req) => {
        if (method !== 'GetSandboxProviderStatus' || polls++) return call(method, req);
        a.version++;
        const { status } = await call(method, req);
        return { status: { receipt: status.receipt, state: 2 } };
    }, a.target);
    assert.equal(polls, 2);
    await assert.rejects(checkInstallation(call, { ...a.target, attachmentEpoch: randomUUID() }));
    await assert.rejects(checkInstallation(async (method, req) => {
        const response = await call(method, req);
        if (response.status) response.status.observed.credentialsInstalled = false;
        return response;
    }, a.target));
    a.expires = nowSeconds();
    await assert.rejects(checkInstallation(call, a.target));
});

test('one exchange serves concurrent workspaces, skips duplicate ticks and renews at the exact margin', async () => {
    const { a, b, state, start } = fixture();
    const tick = start();
    const first = { version: '2', expires: 1100, updated: true };
    assert.deepEqual(await Promise.all([a, b, a].map(s => tick(s.target, allow))), [first, first, undefined]);
    assert.deepEqual([state.issues, a.expires, b.expires, a.activations, b.activations], [1, 1100, 1100, 1, 1]);
    state.now = 1079;
    assert.equal(await tick(a.target, allow), undefined);
    assert.equal(a.reads, 1);
    state.now++;
    assert.deepEqual(await tick(a.target, allow), { version: '3', expires: 1180, updated: true });
    assert.equal(state.issues, 2);
});

test('a lost update reply cannot block another workspace or cause a blind replay after retry or restart', async () => {
    const { a, b, state, start, call } = fixture();
    const tick = start(async (method, req: any) => {
        const result = await call(method, req);
        if (method === 'UpdateProvider' && req.workspaceScope.workspace === a.target.workspace) throw Error('Lost response');
        return result;
    });
    await assert.rejects(tick(a.target, allow));
    assert.equal((await tick(b.target, allow))?.updated, true);
    for (const retry of [tick, start()]) {
        assert.deepEqual(await retry(a.target, allow), { version: '2', expires: 1100, updated: false });
    }
    assert.deepEqual([a.reads, a.version, b.version, state.issues], [3, 2, 2, 1]);
});

test('exchange errors are redacted and backed off, then a withheld expired credential recovers', async () => {
    const { a, b, state, start } = fixture();
    const tick = start();
    await tick(a.target, allow);
    state.now = 1080;
    state.unavailable = true;
    await assert.rejects(tick(a.target, allow), { message: 'Foundry exchange unavailable' });
    await assert.rejects(tick(b.target, allow), /backing off/);
    assert.deepEqual([state.issues, a.version, b.version], [2, 2, 1]);
    state.now = 1101;
    state.unavailable = false;
    assert.deepEqual(await tick(a.target, allow), { version: '3', expires: 1201, updated: true });
});

test('authorization, target, policy and stable profile checks precede any exchange', async () => {
    const { a, state, start, profile } = fixture();
    const tick = start();
    await assert.rejects(tick(a.target, async () => { throw Error('Denied'); }), /Denied/);
    assert.equal(a.reads, 0);
    for (const change of [{ providerId: randomUUID() }, { sandboxId: randomUUID() }, { policyHash: 'b'.repeat(64) },
    { attachmentEpoch: randomUUID() }, { profileVersion: '3' }]) {
        await assert.rejects(tick({ ...a.target, ...change }, allow), /Unexpected/);
    }
    profile.credentials[0].stablePlaceholder = false;
    await assert.rejects(tick(a.target, allow), /profile/);
    profile.credentials[0].stablePlaceholder = true;
    profile.endpoints[0].host = 'other.invalid';
    await assert.rejects(tick(a.target, allow), /profile/);
    assert.equal(state.issues, 0);
});

test('only an expired credential can bypass preflight and only a matching expiry confirms the write', async () => {
    const { a, state, start, call } = fixture();
    a.expires = state.now + 1;
    const tick = start(async (method, req) => {
        const result = await call(method, req);
        if (result.status) Object.assign(result.status, { state: 4, reason: 13 });
        if (method === 'UpdateProvider') delete result.provider.credentialExpirationTimes;
        return result;
    });
    await assert.rejects(tick(a.target, allow), /preflight/);
    assert.equal(state.issues, 0);
    state.now++;
    await assert.rejects(tick(a.target, allow), /Unconfirmed/);
    assert.equal(state.issues, 1);
});

test('unconfirmed activation never marks a workspace ready, even with a valid expiry', async () => {
    for (const fault of ['missing', 'receipt', 'policy', 'installed', 'network', 'reason']) {
        const { a, start, call } = fixture();
        const tick = start(async (method, req: any) => {
            const result = await call(method, req);
            if (req.receiptId) {
                if (fault === 'missing') return {};
                if (fault === 'receipt') result.status.receipt.receiptId = randomUUID();
                if (fault === 'policy') result.status.observed.policyHash = 'changed';
                if (fault === 'installed') result.status.observed.credentialsInstalled = false;
                if (fault === 'network') delete result.status.networkInstanceId;
                if (fault === 'reason') result.status.observed.reason = 15;
            }
            return result;
        });
        await assert.rejects(tick(a.target, allow), /receipt|withheld/);
        assert.deepEqual(await tick(a.target, allow), { version: '2', expires: 1100, updated: false });
        assert.equal(a.reads, 2);
    }
});


test('the provisioner exchanges its projected assertion only for the fixed Foundry audience', async () => {
    const tenant = randomUUID(), client = randomUUID(), assertion = randomUUID();
    const before = nowSeconds();
    const token = await exchangeFoundry(tenant, client, assertion, async (url, options) => {
        assert.equal(url, 'https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token');
        assert.equal(options?.redirect, 'error');
        assert.equal(options?.method, 'POST');
        assert.ok(options.body instanceof URLSearchParams);
        assert.deepEqual(Object.fromEntries(options.body), {
            client_id: client, client_assertion: assertion,
            grant_type: 'client_credentials', scope: 'https://cognitiveservices.azure.com/.default',
            client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
        });
        return Response.json({ token_type: 'Bearer', access_token: 'synthetic', expires_in: 3600 });
    });
    assert.equal(token.value, 'synthetic');
    assert.ok(token.expires >= before + 3480 && token.expires <= nowSeconds() + 3480);
    const denied = { message: 'Workload identity exchange failed' };
    for (const body of [{ token_type: 'Basic' }, { access_token: '' }, { expires_in: 30 }, { expires_in: 86401 }])
        await assert.rejects(exchangeFoundry(tenant, client, assertion, async () => Response.json({
            token_type: 'Bearer', access_token: 'synthetic', expires_in: 3600, ...body
        })), denied);
    await assert.rejects(exchangeFoundry(tenant, client, assertion, async () => { throw Error(assertion); }), denied);
});
