import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Ownership, Provisioner } from '@remote-ahp/aca-provisioning';
import { run, type Operator } from '../dist/demo.js';
import { azureCli, managementOptions, names, privateRoute, type Azure, type RecordData } from '../dist/azure.js';
import { journal, load, lockState } from '../dist/state.js';

const sub = 'aaaaaaaa-1111-4111-8111-111111111111';
const tenant = 'cccccccc-3333-4333-8333-333333333333';
const sid = 'bbbbbbbb-2222-4222-8222-222222222222';
const privateNames = { rg: 'example', group: 'acawss-sg-' + 'a'.repeat(13), account: 'example' };
const record = { subscription: sub, owner: 'a'.repeat(32) };
const sandboxType = 'Microsoft.App/sandboxGroups';
const modelType = 'Microsoft.CognitiveServices/accounts';
const managedType = 'Microsoft.ManagedIdentity/userAssignedIdentities';

test('sandbox management selects only the subscription for Azure CLI token requests', () => {
    assert.deepEqual(managementOptions(names(record).group), { subscription: sub });
});

async function directory(t: TestContext) {
    const dir = await mkdtemp(join(tmpdir(), 'remote-ahp-operator-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

async function demo(t: TestContext, failure = '') {
    const state = await directory(t);
    const file = join(state, 'active.json');
    const stop = new AbortController();
    const resources: { type: string; name: string }[] = [];
    const calls: string[][] = [];
    const events: string[] = [];
    const cloud = { active: sub, tenant, exists: false, tag: '', pending: false, busy: false, read: 0,
        deleted: 0, removed: 0, port: false, sid, objectId: sid, privateState: 'Approved' };
    const azure: Azure = async <T>(...args: string[]): Promise<T> => {
        calls.push(args);
        const get = (flag: string) => args[args.indexOf(flag) + 1];
        const op = args.slice(0, 2).join(' ');
        const result = (value?: unknown) => value as T;
        if (op === 'account show') return result({ id: cloud.active, tenantId: cloud.tenant,
            environmentName: 'AzureCloud', state: 'Enabled' });
        if (op === 'ad signed-in-user') {
            assert.deepEqual(args, ['ad', 'signed-in-user', 'show', '--query', 'id']);
            if (failure === 'switch-subscription') cloud.active = sid;
            if (failure === 'switch-tenant') cloud.tenant = sid;
            return result(cloud.objectId);
        }
        assert.equal(get('--subscription'), sub);
        if (op === 'group exists') return result(cloud.exists);
        if (op === 'group create') {
            assert.ok(existsSync(file));
            cloud.exists = true;
            cloud.tag = get('--tags').split('=')[1];
            return result();
        }
        if (op === 'group show') return result(failure === 'owner' && !cloud.read++ ? 'foreign' : cloud.tag);
        if (op === 'resource list') return result(resources);
        if (op === 'group delete') {
            cloud.deleted++;
            cloud.exists = false;
            return result();
        }
        if (op === 'identity create') {
            resources.push({ type: managedType, name: get('-n') });
            return result();
        }
        const accountId = (rg: string, account: string) =>
            `/subscriptions/${sub}/resourceGroups/${rg}/providers/${modelType}/${account}`;
        if (op === 'identity show') {
            return result({ id: 'managed', principalId: 'managed-object', tags: { acaTaskDemo: get('-n') } });
        }
        if (op === 'rest -m') {
            const url = new URL(get('-u'));
            const body = JSON.parse(get('--body'));
            const name = url.pathname.split('/').at(-1)!;
            if (url.pathname.includes(sandboxType)) {
                assert.deepEqual(body.identity.userAssignedIdentities, { managed: {} });
                resources.push({ type: sandboxType, name });
            } else {
                assert.equal(body.properties.disableLocalAuth, true);
                assert.equal(body.properties.publicNetworkAccess, 'Enabled');
                resources.push({ type: modelType, name });
                if (failure === 'account') throw Error('identifiable upstream diagnostic');
            }
            return result();
        }
        if (op === 'resource show') {
            if (get('--ids') === 'env') return result({ properties: { publicNetworkAccess: 'Disabled', environmentMode: 'Express' } });
            if (get('--ids').endsWith(privateNames.group)) return result({ location: 'eastus2', properties: {
                publicNetworkAccess: 'Disabled', environmentId: 'env', defaultDomain: 'test.eastus2.azurecontainerapps.io'
            } });
            return result({ location: 'eastus2', properties: { provisioningState: 'Succeeded' } });
        }
        if (op === 'role assignment') {
            assert.ok(get('--scope').includes(get('--assignee-object-id') === sid ? sandboxType : modelType));
            return result();
        }
        if (op === 'cognitiveservices account') {
            if (args[2] === 'deployment') return result({ properties: { provisioningState: 'Succeeded' } });
            if (args.includes('--query')) return result(cloud.pending ? 'Creating' : 'Succeeded');
            return result({ id: accountId(get('-g'), get('-n')), tags: { acaTaskDemo: get('-n') },
                properties: { publicNetworkAccess: get('-g') === 'example' ? 'Disabled' : 'Enabled', disableLocalAuth: true } });
        }
        if (op === 'deployment group') return result({ properties: { outputs: {
            environmentId: { value: 'env' }, sandboxGroup: { value: privateNames.group }
        } } });
        if (op === 'network private-endpoint') return result({
            privateLinkServiceConnections: [{ privateLinkServiceConnectionState: { status: cloud.privateState },
                privateLinkServiceId: get('-n') === 'acawss-pe' ? 'env' : accountId('example', 'example') }],
            networkInterfaces: [{ id: get('-n') }]
        });
        if (op === 'network nic') return result({ ipConfigurations: [{
            privateIPAddress: get('--ids') === 'acawss-pe' ? '10.203.0.1' : '10.203.0.2',
            privateLinkConnectionProperties: { fqdns: ['example.services.ai.azure.com'] }
        }] });
        throw Error('Unknown management command');
    };
    let current: Ownership | undefined;
    const operator: Operator = {
        state, signal: stop.signal, privateNames, az: () => azure,
        delay: async () => { cloud.pending = false; events.push('wait'); },
        provisioner: group => {
            assert.equal(group.subscriptionId, sub);
            const api: Provisioner = {
                async isEmpty() {
                    if (failure === 'propagation' && !cloud.read++) throw Error();
                    return !cloud.busy;
                },
                async remove(owner) {
                    if (owner.sandboxId !== cloud.sid) throw Error('ownership mismatch');
                    cloud.removed++;
                    cloud.port = false;
                },
                async provision(plan) {
                    assert.deepEqual(plan.developer, { tenantId: tenant, objectId: sid });
                    assert.ok(plan.files?.['anonymous-get.mjs'].length);
                    const privateGroup = group.sandboxGroup === privateNames.group;
                    assert.equal(plan.route.network, privateGroup ? 'private' : 'public');
                    if (privateGroup) assert.equal(plan.foundry?.privateIp, '10.203.0.2');
                    const label = plan.route.network + '-abcdef123456';
                    await plan.checkpoint({ ...group, label });
                    current = { ...group, label, sandboxId: sid };
                    await plan.checkpoint(current);
                    if (failure === 'stage') throw Error('identifiable upstream diagnostic');
                    cloud.port = true;
                    const entry = { sandbox_id: sid, host: 'host.eastus2.adcproxy.io', network: 'public' } as const;
                    await plan.saveKey(entry, 'b'.repeat(64));
                    return entry;
                },
                async countResponses() {
                    events.push('count');
                    if (failure === 'evidence') throw Error('evidence failed');
                    return 3;
                }
            };
            return api;
        },
        async pause() {
            const active = await load(state);
            const dir = join(state, active!.owner.slice(0, 12), 'ahp-' + current!.label);
            const key = join(dir, 'host.key');
            const map = join(dir, 'sessions.json');
            if (!events.includes('first')) {
                assert.equal((await stat(key)).mode & 0o777, 0o600);
                assert.equal((await stat(map)).mode & 0o777, 0o600);
                assert.equal(JSON.parse(await readFile(map, 'utf8')).demo.sandbox_id, sid);
                const secret = await readFile(key, 'utf8');
                for (const text of [JSON.stringify(calls), await readFile(file, 'utf8'), await readFile(map, 'utf8')]) {
                    assert.ok(!text.includes(secret));
                }
                events.push('first');
                if (failure === 'interrupt') {
                    stop.abort();
                    throw Error('interrupted');
                }
            } else {
                assert.ok(!existsSync(key) && existsSync(map));
                events.push('reconnect');
            }
        }
    };
    async function recover(data: RecordData = record) {
        await journal(state, data).begin();
        cloud.tag = data.owner;
    }
    return { state, operator, cloud, events, calls, resources, recover, azure, file };
}

test('public operator records intent before mutation, deletes key only and cleans up after reconnect', async t => {
    const d = await demo(t, 'propagation');
    await run('public', d.operator);
    assert.deepEqual(d.events, ['wait', 'first', 'reconnect', 'count']);
    assert.equal(d.cloud.removed, 1);
    assert.equal(d.cloud.deleted, 1);
    assert.equal(d.calls.filter(call => call[0] === 'role').length, 2);
    assert.equal(existsSync(d.file), false);
    await run('down', d.operator);
    assert.equal(d.cloud.deleted, 1);
});

test('a change of Azure context during Graph user lookup aborts before provisioning', async t => {
    for (const failure of ['switch-subscription', 'switch-tenant']) {
        const d = await demo(t, failure);
        await assert.rejects(run('public', d.operator), /changed during the user lookup/);
        assert.ok(!d.cloud.exists && !existsSync(d.file));
        assert.equal(d.calls.length, 3);
    }
});

test('private foundation is verified and never mutated or deleted', async t => {
    const d = await demo(t);
    await run('private', d.operator);
    assert.equal(d.cloud.removed, 1);
    assert.equal(d.cloud.deleted, 0);
    assert.ok(!d.calls.some(args => args.includes('create') || args.includes('delete')));
    d.cloud.privateState = 'Pending';
    await assert.rejects(run('private', d.operator), /private link/);
    assert.equal(d.cloud.removed, 1);
    d.cloud.privateState = 'Approved';
    const props = { publicNetworkAccess: 'Disabled', environmentId: 'env', defaultDomain: 'test.eastus2.azurecontainerapps.io' };
    const az: Azure = (...args) => d.azure(...args, '--subscription', sub);
    await assert.rejects(privateRoute(az, { ...privateNames, account: 'wrong' }, props,
        `/subscriptions/${sub}/resourceGroups/example/providers/${modelType}/example`), /private address/);
    await assert.rejects(run('private', { ...d.operator, privateNames: undefined }), /private/);
});

test('a failed stage, account creation, interruption or failed evidence still removes owned resources', async t => {
    for (const failure of ['account', 'stage', 'interrupt', 'evidence']) {
        const d = await demo(t, failure);
        if (failure === 'evidence') await run('public', d.operator);
        else await assert.rejects(run('public', d.operator), /^Error: Demo interrupted or failed/);
        assert.equal(d.cloud.deleted, 1);
        assert.equal(d.cloud.port, false);
        assert.ok(!existsSync(d.file));
    }
});

test('ownership failure preserves recovery state but deletes the key', async t => {
    const d = await demo(t, 'owner');
    await assert.rejects(run('public', d.operator), /ownership/);
    const active = await load(d.state);
    assert.ok(active && !existsSync(join(d.state, active.owner.slice(0, 12), 'ahp-public-abcdef123456', 'host.key')));
    await assert.rejects(run('public', d.operator), /Previous demo/);
    await run('down', d.operator);
    assert.equal(d.cloud.deleted, 1);
});

test('recovery verifies the subscription, protected group, inventory and absence of unrelated sandboxes', async t => {
    const d = await demo(t);
    d.cloud.exists = true;
    await assert.rejects(run('public', d.operator), /already exists/);
    await d.recover();
    d.cloud.active = sid;
    await assert.rejects(run('down', d.operator), /subscription/);
    d.cloud.active = sub;
    d.resources.push({ type: sandboxType, name: 'wrong' });
    await assert.rejects(run('down', d.operator), /Unexpected resources/);
    d.resources[0].name = 'ahp-public-' + record.owner.slice(0, 12);
    d.cloud.busy = true;
    await assert.rejects(run('down', d.operator), /Sandboxes remain/);
    assert.equal(d.cloud.deleted, 0);
    d.cloud.busy = false;
    await run('down', d.operator);
    assert.equal(d.cloud.deleted, 1);
});

test('recovery waits for the account, then checks the ownership tag again', async t => {
    const d = await demo(t);
    await d.recover();
    d.cloud.exists = d.cloud.pending = true;
    d.resources.push({ type: modelType, name: 'ahppublic' + record.owner.slice(0, 12) });
    await assert.rejects(run('down', { ...d.operator, delay: async () => {
        d.cloud.tag = 'foreign';
        d.cloud.pending = false;
    } }), /ownership/);
    assert.equal(d.cloud.deleted, 0);
    d.cloud.exists = false;
    await run('down', d.operator);
    assert.ok(!existsSync(d.file));
});

test('a newly created group must be empty before any sandbox is provisioned', async t => {
    const d = await demo(t);
    d.cloud.busy = true;
    await assert.rejects(run('public', d.operator), /Sandboxes remain/);
    assert.equal(d.cloud.deleted, 0);
    assert.equal(d.cloud.removed, 0);
    assert.ok(existsSync(d.file));
    d.cloud.busy = false;
    await run('down', d.operator);
    assert.equal(d.cloud.deleted, 1);
});

test('down recovers an existing private journal and checks the recorded ID', async t => {
    const d = await demo(t);
    await d.recover({ ...record, private: privateNames });
    const folder = join(d.state, record.owner.slice(0, 12), 'ahp-private-abcdef123456');
    await mkdir(folder, { mode: 0o700 });
    await writeFile(join(folder, 'sandbox.id'), sid);
    d.cloud.sid = sub;
    await assert.rejects(run('down', d.operator));
    assert.equal(d.cloud.removed, 0);
    d.cloud.sid = sid;
    await run('down', d.operator);
    assert.equal(d.cloud.removed, 1);
    assert.equal(d.cloud.deleted, 0);
});

test('local state rejects concurrent runs, insecure permissions, invalid records and symlinked work', async t => {
    const d = await demo(t);
    const release = await lockState(d.state);
    try { await assert.rejects(run('down', d.operator), /locked/); } finally { await release(); }
    await chmod(d.state, 0o755);
    await assert.rejects(run('down', d.operator), /private/);
    await chmod(d.state, 0o700);
    await writeFile(d.file, JSON.stringify({ ...record, owner: '../elsewhere' }), { mode: 0o600 });
    await assert.rejects(run('down', d.operator), /record/);
    await writeFile(d.file, JSON.stringify(record));
    await symlink(d.state, join(d.state, record.owner.slice(0, 12)));
    await assert.rejects(run('down', d.operator), /private/);
    assert.equal(d.cloud.deleted, 0);
});

test('management commands suppress diagnostics and parse JSON or empty responses', async () => {
    const fake = (stdout: string) => azureCli(undefined, async () => ({ stdout }));
    assert.deepEqual(await fake('{"enabled":true}')('show'), { enabled: true });
    assert.equal(await fake('')('show'), undefined);
    await assert.rejects(fake('private diagnostic')('show'), /^Error: Azure management command failed/);
    await assert.rejects(azureCli(undefined, async () => { throw Error('private diagnostic'); })('show'),
        /^Error: Azure management command failed/);
});

test('the command accepts help and an empty recovery run offline and rejects unknown arguments', async t => {
    const home = await directory(t);
    for (const [arg, code] of [['--help', 0], ['down', 0], ['bad', 2]] as const) {
        const result = spawnSync(process.execPath, ['dist/main.js', arg], {
            cwd: new URL('../', import.meta.url), env: { HOME: home, PATH: '' }
        });
        assert.equal(result.status, code);
    }
});
