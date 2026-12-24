import { createHttpHeaders } from '@azure/core-rest-pipeline';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SandboxGroupClient, endpointForRegion, DATA_PLANE_SCOPE } from '@azure/containerapps-sandbox';
import type { SandboxPort } from '@azure/containerapps-sandbox';
import { createProvisioner, type Ownership, type Plan, type Assignment } from '../dist/index.js';
import { workspace } from '../dist/workspace.js';
import { assignment, portRequest } from '../dist/policy.js';

const subscriptionId = 'aaaaaaaa-1111-4111-8111-111111111111';
const id = 'bbbbbbbb-2222-4222-8222-222222222222';
const group = { subscriptionId, resourceGroup: 'example', sandboxGroup: 'test-group' };
const developer = { tenantId: subscriptionId, objectId: id };
const foundry = { account: 'example', identityResourceId:
    `/subscriptions/${subscriptionId}/resourceGroups/example/providers/Microsoft.ManagedIdentity/userAssignedIdentities/example` };
const route = { network: 'public' } as const;
const privateRoute = { network: 'private', ip: '10.203.0.1', vnetConnection: 'example',
    domain: 'test.eastus2.azurecontainerapps.io' } as const;
const event = { scheme: 'https', method: 'POST', host: 'example.services.ai.azure.com', path: '/openai/v1/responses' };

// Exercise the actual SDK serializers, authentication pipeline, file upload and response parsers.
// Only the HTTP transport and the clock are substituted.
function setup(failure = '') {
    let sandbox: Record<string, any> | undefined;
    let ports: SandboxPort[] = [];
    let owner: Ownership | undefined;
    let key: Uint8Array | undefined;
    let result: Assignment | undefined;
    let deleted = 0;
    const steps: string[] = [];
    const scopes: (string | string[])[] = [];
    const policies: any[] = [];
    const controller = new AbortController();
    const credential = { async getToken(scope: string | string[]) {
        scopes.push(scope);
        return { token: 'dummy', expiresOnTimestamp: Date.now() + 60 * 60_000 };
    } };
    const client = new SandboxGroupClient(credential, endpointForRegion('eastus2'),
        subscriptionId, group.resourceGroup, group.sandboxGroup, {
            retryOptions: { maxRetries: 0 },
            httpClient: { async sendRequest(request) {
                const url = new URL(request.url);
                assert.equal(url.origin, 'https://management.eastus2.azuredevcompute.io');
                assert.equal(url.searchParams.get('api-version'), '2026-09-01-preview');
                const headers = createHttpHeaders();
                headers.set('content-type', 'application/json');
                const reply = (data: unknown, status = 200) => ({ request, headers, status, bodyAsText: JSON.stringify(data) });
                const action = url.pathname.split('/sandboxes').at(-1);
                const payload = typeof request.body === 'string' ? JSON.parse(request.body) : undefined;
                if (!action && request.method === 'GET') {
                    if (failure === 'occupied') throw Error('private diagnostic');
                    const label = url.searchParams.get('labels');
                    if (sandbox && label) assert.equal(label, 'remote-ahp=' + sandbox.labels['remote-ahp']);
                    return reply({ value: sandbox ? [sandbox] : [] });
                }
                if (!action && request.method === 'POST') {
                    assert.equal(payload.labels['remote-ahp'], owner?.label);
                    assert.deepEqual(payload.ports, []);
                    assert.equal(payload.egressPolicy.defaultAction, 'Deny');
                    assert.equal(payload.lifecycle.autoDeletePolicy.deleteIntervalInSeconds, 3600);
                    assert.equal(payload.lifecycle.autoSuspendPolicy.interval, 900);
                    if (failure === 'custom') assert.deepEqual(payload.sourcesRef.diskImage, { id, isPublic:false });
                    else assert.equal(payload.sourcesRef.diskImage.name, 'azure-dev');
                    steps.push('create');
                    sandbox = { id, ...payload, state: 'Creating' };
                    if (failure === 'create') throw Error('lost reply');
                    return reply(sandbox, 201);
                }
                assert.ok(sandbox);
                if (request.method === 'DELETE') {
                    assert.equal(action, '/' + id);
                    if (failure === 'cleanup') throw Error('remote diagnostic');
                    deleted++;
                    sandbox = undefined;
                    return reply(undefined, 204);
                }
                if (action === '/' + id) {
                    sandbox.state = failure === 'stopped' ? 'Stopped' : 'Running';
                    if (failure === 'vnet') sandbox.vnetConnectionName = 'other';
                    return reply(sandbox);
                }
                if (action === '/' + id + '/ports') {
                    if (failure === 'extra') return reply({ ports: [{ port: 22 }] });
                    return reply({ ports });
                }
                if (action === '/' + id + '/ports/add') {
                    steps.push('add');
                    const suffix = sandbox.vnetConnectionName ? privateRoute.domain : 'eastus2.adcproxy.io';
                    ports = [{ ...payload, url: 'https://host.' + suffix }];
                    if (failure === 'anonymous') ports[0].auth!.anonymous = true;
                    return reply({ ports });
                }
                if (action === '/' + id + '/files') {
                    const path = url.searchParams.get('path')!;
                    assert.equal(url.searchParams.get('mode'), '384');
                    assert.ok(request.body instanceof Uint8Array);
                    assert.ok(!path.endsWith('/host.key'));
                    if (path.endsWith('/host.sha256')) {
                        steps.push('key');
                        key = request.body;
                    } else steps.push(path);
                    return reply({ success: failure !== 'upload', bytesWritten: request.body.length }, 201);
                }
                if (action === '/' + id + '/egresspolicy') {
                    steps.push('policy');
                    policies.push(payload);
                    if (failure === 'egress' && payload.rules) payload.rules[0].match.host = '*';
                    if (failure === 'identity' && payload.rules) {
                        payload.rules[0].action.headers[1].valueRef.managedIdentityRef.identityResourceId = 'other';
                    }
                    return reply(failure === 'audit' ? { ...payload, enforcementMode: 'Audit' } : payload);
                }
                if (action === '/' + id + '/executeShellCommand') {
                    const command: string = payload.command;
                    let stdout = '';
                    if (command.includes('cat status')) stdout = failure === 'setup' ? '1' : '0';
                    if (command.includes('resolve.sh')) stdout = '10.203.0.2\n';
                    if (command.includes('start.sh')) {
                        steps.push('ready');
                        if (failure === 'abort') controller.abort();
                        stdout = 'Agent Host ready\n';
                    }
                    return reply({ exitCode: failure === 'exec' ? 1 : 0, stdout, stderr: 'private diagnostic' });
                }
                if (action === '/' + id + '/egressDecisions') return reply({ http: {
                    allowed: [event, { ...event, scheme: 'http' }, { ...event, method: 'GET' },
                        { ...event, host: 'different' }, { ...event, path: '/' }], denied: [event]
                } });
                throw Error('Unexpected SDK method');
            } }
        });
    const api = workspace(group, client.sandboxes, async (_, signal) => signal.throwIfAborted());
    const plan: Plan = {
        developer, route, foundry, signal: controller.signal, files: { 'readme.txt': Buffer.from('sample') },
        async checkpoint(value) { owner = value; },
        async saveKey(entry, secret) {
            assert.ok(key && !Buffer.from(secret).equals(key));
            assert.equal(createHash('sha256').update(secret).digest('hex'),Buffer.from(key).toString());
            assert.ok(/^[a-f0-9]{64}$/.test(secret));
            assert.ok(!JSON.stringify([entry, owner, policies]).includes(secret));
            if (failure === 'storage') throw Error('private diagnostic');
            steps.push('saved');
            result = entry;
        }
    };
    return { api, plan, controller, steps, policies, scopes, get owner() { return owner!; },
        get deleted() { return deleted; }, get result() { return result; } };
}

test('Azure Repos requires a developer credential callback before creating any sandbox',async ()=>{
    const t=setup();
    const environment={checkout:{git:'https://dev.azure.com/fabrikam/team/_git/app',commit:'a'.repeat(40)}};
    await assert.rejects(t.api.provision({...t.plan,environment,files:{}}),/preflight/);
    assert.equal(t.owner,undefined);
    assert.deepEqual(t.scopes,[]);
});

test('a public assignment passes through the SDK and a separate key callback', async () => {
    const t = setup();
    const phases: string[] = [];
    t.plan.progress = phase => phases.push(phase);
    assert.equal(await t.api.isEmpty(), true);
    assert.deepEqual(await t.api.provision(t.plan), {
        host: 'host.eastus2.adcproxy.io', network: 'public', sandbox_id: id
    });
    assert.equal(t.result?.sandbox_id, t.owner.sandboxId);
    assert.deepEqual(phases, ['creation', 'host setup', 'ingress verification', 'credential storage']);
    assert.ok(t.scopes.flat().every(scope => scope === DATA_PLANE_SCOPE) && t.scopes.length);
    assert.ok(t.steps.includes('/opt/acawss/files/readme.txt'));
    assert.deepEqual(t.steps.slice(-6), ['policy', 'policy', 'key', 'ready', 'add', 'saved']);
    assert.equal(t.policies[0].defaultAction, 'Deny');
    assert.equal(t.policies[0].hostRules.length, 4);
    const policy = t.policies[1];
    assert.equal(policy.defaultAction, 'Deny');
    assert.equal(policy.trafficInspection, 'Full');
    assert.deepEqual(policy.rules[0].match, { host: event.host, scheme: 'https', methods: ['POST'], path: event.path });
    const [remove, auth] = policy.rules[0].action.headers;
    assert.deepEqual(remove, { name: 'api-key', operation: 'Remove' });
    assert.equal(auth.valueRef.managedIdentityRef.identityResourceId, foundry.identityResourceId);
    assert.equal(await t.api.countResponses(t.owner, foundry.account), 1);
    assert.equal(await t.api.isEmpty(), false);
    await t.api.remove(t.owner);
    await t.api.remove(t.owner);
    assert.equal(t.deleted, 1);
});

test('SDK preserves a private disk, repo push boundary and separate identities for packages and models', async () => {
    const t = setup('custom');
    const organization = 'example', project = 'app';
    const identityResourceId = foundry.identityResourceId + '-devops';
    await t.api.provision({...t.plan,environment:{
        diskImage:{id},
        git:{remote:{provider:'azureRepos',organization,project,repository:'backend',identityResourceId,access:'push'}},
        nuget:{azureArtifacts:{organization,project,feed:'packages',identityResourceId,downloadHosts:['data.blob.core.windows.net']}}
    }});
    const [model,refs,fetch,push,feed,download] = t.policies[1].rules;
    assert.equal(model.action.headers[1].valueRef.managedIdentityRef.identityResourceId,foundry.identityResourceId);
    for (const rule of [refs,fetch,push,feed]) {
        assert.equal(rule.action.headers[1].valueRef.managedIdentityRef.identityResourceId,identityResourceId);
        assert.equal(rule.action.headers[1].valueRef.managedIdentityRef.resource,'499b84ac-1321-427f-aa17-267ca6975798');
    }
    assert.equal(push.match.path,'/example/app/_git/backend/git-receive-pack');
    assert.equal(feed.match.path,'/example/app/_packaging/packages/nuget/v3/*');
    assert.ok(download.action.headers.every((h: { operation: string }) => h.operation==='Remove'));
    const github = setup();
    await github.api.provision({...github.plan, foundry:undefined, environment:{
        git:{remote:{provider:'github',organization,repository:'backend',secretId:'app',secretKey:'GIT_BASIC',access:'read'}}
    }});
    assert.equal(github.policies[1].rules.length,2);
    assert.deepEqual(github.policies[1].rules[0].action.headers[1].valueRef,
        {secretRef:{secretId:'app',secretKey:'GIT_BASIC',format:'Basic {value}'}});
});

test('private routing checks sandbox DNS, optional inference and workspace input', async () => {
    const t = setup();
    const plan = { ...t.plan, route: privateRoute, foundry: { ...foundry, privateIp: '10.203.0.2' } };
    assert.deepEqual(await t.api.provision(plan), {
        sandbox_id: id, ip: privateRoute.ip, host: 'host.' + privateRoute.domain
    });
    const wrong = setup();
    await assert.rejects(wrong.api.provision({ ...wrong.plan, route: privateRoute,
        foundry: { ...foundry, privateIp: '10.203.0.3' } }), /host setup/);
    assert.equal(wrong.steps.includes('add'), false);
    const empty = setup();
    await empty.api.provision({ ...empty.plan, files: undefined, foundry: undefined });
    assert.deepEqual(empty.policies[1], { defaultAction: 'Deny' });
});

test('preflight stops invalid or mixed plans before creating anything', async () => {
    for (const config of [
        { route: { ...route, ip: '10.0.0.1' } }, { route: privateRoute },
        { route: { ...privateRoute, domain: 'host.example.com' } },
        { developer: { ...developer, objectId: '' } }, { foundry: { ...foundry, account: 'foo;cmd' } },
        { foundry: { ...foundry, identityResourceId: 'other' } }
    ]) {
        const t = setup();
        await assert.rejects(t.api.provision({ ...t.plan, ...config }), /preflight/);
        assert.deepEqual(t.steps, []);
    }
    const t = setup('occupied');
    await assert.rejects(t.api.provision(t.plan), /preflight/);
    assert.equal(t.owner, undefined);
    const invalid = setup();
    await assert.rejects(invalid.api.provision({ ...invalid.plan, files: { '../host.key': Buffer.alloc(0) } }));
    assert.equal(invalid.steps.includes('add'), false);
});

test('partial creation, interruptions, failed checks and credential failures clean up without sharing errors', async () => {
    for (const failure of ['create', 'stopped', 'vnet', 'extra', 'exec', 'setup', 'upload', 'audit',
        'egress', 'identity', 'abort', 'anonymous', 'storage']) {
        const t = setup(failure);
        let confirmed = false;
        t.plan.rolledBack = async () => { confirmed = t.deleted === 1; };
        await assert.rejects(t.api.provision(t.plan), /^Error: Sandbox (.* failed|setup cancelled)\.$/);
        assert.ok(confirmed);
        assert.equal(t.deleted, 1, failure);
        assert.equal(t.result, undefined);
        if (!['anonymous', 'storage'].includes(failure)) assert.ok(!t.steps.includes('add'));
        if (['egress', 'identity', 'audit', 'vnet'].includes(failure)) assert.ok(!t.steps.includes('key'));
    }
});

test('a failed local rollback callback cannot leak provider diagnostics', async () => {
    const t = setup('storage');
    t.plan.rolledBack = async () => { throw Error('private diagnostic'); };
    await assert.rejects(t.api.provision(t.plan), /^Error: Sandbox removed\. Local cleanup failed\.$/);
    assert.equal(t.deleted, 1);
});

test('recovery never deletes a different group or sandbox and reports failed deletion', async () => {
    const t = setup('cleanup');
    await t.api.provision(t.plan);
    for (const other of [{ subscriptionId: id }, { label: 'wrong' }, { labelKey: 'unrelated' },
        { sandboxId: subscriptionId }, { sandboxGroup: 'other' }]) {
        await assert.rejects(t.api.remove({ ...t.owner, ...other }), /ownership/);
    }
    await assert.rejects(t.api.remove(t.owner), /unconfirmed/);
    assert.equal(await t.api.isEmpty(), false);
    assert.equal(t.deleted, 0);
});

test('check the complete port authorization and the exact regional hostname', () => {
    const good = { ...portRequest(developer), url: 'https://app.eastus2.adcproxy.io/' };
    for (const extra of [{ anonymous: true }, { github: { enabled: true } },
        ...[{ enabled: false }, { tenantIds: [id] }, { objectIds: [] }, { emails: ['test@example.org'] },
            { objectIds: [id, id] }, { emailSuffixes: ['example.org'] }].map(change => ({
            entraId: { ...good.auth.entraId, ...change }
        }))]) {
        assert.throws(() => assignment(id, [{ ...good, auth: { ...good.auth, ...extra } }], developer, route));
    }
    for (const url of ['http://app.eastus2.adcproxy.io', 'https://a.app.eastus2.adcproxy.io',
        'https://app.eastus2.adcproxy.io.example.org', 'https://app.eastus2.adcproxy.io/?x',
        'https://user@app.eastus2.adcproxy.io']) {
        assert.throws(() => assignment(id, [{ ...good, url }], developer, route));
    }
    assert.throws(() => assignment(id, [{ ...good, port: 8081 }], developer, route));
});

test('factory binds a credential to a group without acquiring any token on import', async () => {
    const credential = { async getToken() { throw Error('credential rejected'); } };
    assert.throws(() => createProvisioner(credential, { ...group, resourceGroup: '../other' }));
    const api = createProvisioner(credential, group);
    await assert.rejects(api.isEmpty(), /inventory unavailable/);
});
