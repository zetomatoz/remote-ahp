// Disposable registrations only. The operator supplies the APIM client credential separately.
// With run and sub set: node hook-entra.mts create <owner-oid> [--short] | cleanup <owner-oid>
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

const [mode, owner, option] = process.argv.slice(2);
const { run, sub } = process.env;
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
assert(run && /^[a-f0-9]{12}$/.test(run) && sub && guid.test(sub) && guid.test(owner));
assert(mode === 'create' || mode === 'cleanup');
assert(process.argv.length === 4 || (process.argv.length === 5 && mode === 'create' && option === '--short'));
const directory = new URL('../../tests/results/', import.meta.url);
const file = new URL('hook-entra-' + run + '.json', directory);
const graph = 'https://graph.microsoft.com/v1.0';
const policies = '/policies/tokenLifetimePolicies';
const marker = 'remote-ahp-' + run + '-' + owner;
const policyName = marker + '-10min';
const name = (role: Role) => 'ahp-cm-' + role + '-' + run;
const roles = ['fixture', 'client', 'hook'] as const;
type Role = (typeof roles)[number];
type Registration = { id: string; appId: string; spId?: string };
type RecordData = Partial<Record<Role, Registration>> & {
    run: string;
    sub: string;
    tenant: string;
    owner: string;
    scopeId: string;
    policyId?: string;
    policyAssigned?: boolean;
    cleaned?: boolean;
};

function account(...args: string[]) {
    try {
        return JSON.parse(
            execFileSync('az', ['account', ...args, '--subscription', sub!, '-o', 'json'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 30000
            })
        );
    } catch {
        throw Error('Azure CLI user authentication failed.');
    }
}
const current = account('show');
const tenant = current.tenantId;
assert(
    current.id === sub &&
        current.environmentName === 'AzureCloud' &&
        current.user.type === 'user' &&
        guid.test(tenant)
);
const auth = account('get-access-token', '--resource-type', 'ms-graph');
assert(
    auth.subscription === sub && auth.tenant === tenant && auth.tokenType === 'Bearer' && auth.accessToken
);
async function call(path: string, method = 'GET', body?: object, missing = false) {
    const result = await fetch(graph + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + auth.accessToken, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body)
    });
    if (missing && result.status === 404) return undefined;
    if (!result.ok) {
        const code = ((await result.json().catch(() => null)) as any)?.error?.code;
        throw Object.assign(
            Error(
                'Graph ' +
                    method +
                    ' ' +
                    path +
                    ' ' +
                    result.status +
                    (typeof code === 'string' && /^[\w.]+$/.test(code) ? ' ' + code : '')
            ),
            { status: result.status }
        );
    }
    return result.status === 204 ? undefined : ((await result.json()) as any);
}
async function list(path: string) {
    const result = await call(path);
    assert(Array.isArray(result.value) && !result['@odata.nextLink']);
    return result.value as any[];
}
async function eventually(check: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 20; attempt++) {
        if (await check()) return;
        await pause(1500);
    }
    throw Error('Graph changes are still propagating. Keep the recovery record.');
}
assert((await call('/me?$select=id')).id === owner);
const record: RecordData =
    mode === 'create'
        ? { run, sub, tenant, owner, scopeId: randomUUID() }
        : JSON.parse(readFileSync(file, 'utf8'));
assert(record.run === run && record.sub === sub && record.tenant === tenant && record.owner === owner);
function save(initial = false) {
    const target = initial ? file : new URL(file.href + '.' + randomUUID());
    writeFileSync(target, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    if (!initial) renameSync(target, file);
}
function check(item: any, role: Role, id: string) {
    assert(
        item.id === id &&
            item.appId === record[role]!.appId &&
            item.displayName === name(role) &&
            item.tags.includes(marker),
        'Registration ownership mismatch for ' + role
    );
}
async function register(role: Role, options: object = {}) {
    const app = await call('/applications', 'POST', {
        displayName: name(role),
        tags: [marker],
        signInAudience: 'AzureADMyOrg',
        ...options
    });
    assert(guid.test(app.id) && guid.test(app.appId));
    const entry: Registration = { id: app.id, appId: app.appId };
    record[role] = entry;
    save();
    const path = '/applications/' + entry.id;
    await eventually(async () => Boolean(await call(path, 'GET', undefined, true)));
    if (role !== 'client') {
        const description = 'Read and write the disposable Git fixture as the signed-in user.';
        const scopes =
            role === 'hook'
                ? []
                : [
                      {
                          id: record.scopeId,
                          value: 'Git.Access',
                          type: 'User',
                          isEnabled: true,
                          adminConsentDisplayName: 'Access the disposable Git fixture',
                          adminConsentDescription: description,
                          userConsentDisplayName: 'Access the disposable Git fixture',
                          userConsentDescription: description
                      }
                  ];
        await call(path, 'PATCH', {
            identifierUris: ['api://' + entry.appId],
            api: { requestedAccessTokenVersion: 1, oauth2PermissionScopes: scopes }
        });
        await eventually(async () => (await call(path)).identifierUris.includes('api://' + entry.appId));
    }
    const configured = await call(path);
    check(configured, role, entry.id);
    assert(configured.signInAudience === 'AzureADMyOrg' && !configured.api.preAuthorizedApplications.length);
    assert.deepEqual(
        configured.requiredResourceAccess,
        role === 'client' ? (options as any).requiredResourceAccess : []
    );
    if (role === 'client') assert.deepEqual(configured.web.redirectUris, (options as any).web.redirectUris);
    else {
        const scopes = configured.api.oauth2PermissionScopes;
        assert(
            configured.api.requestedAccessTokenVersion === 1 && scopes.length === (role === 'hook' ? 0 : 1)
        );
        if (role === 'fixture')
            assert(
                scopes[0].id === record.scopeId &&
                    scopes[0].value === 'Git.Access' &&
                    scopes[0].type === 'User' &&
                    scopes[0].isEnabled
            );
    }
    const sp = await call('/servicePrincipals', 'POST', { appId: entry.appId, tags: [marker] });
    assert(guid.test(sp.id));
    entry.spId = sp.id;
    save();
    check(sp, role, sp.id);
    await eventually(async () => Boolean(await call('/servicePrincipals/' + sp.id, 'GET', undefined, true)));
    return entry;
}
async function shortLifetime() {
    const assigned = '/servicePrincipals/' + record.fixture!.spId + '/tokenLifetimePolicies';
    try {
        assert.equal((await list(assigned)).length, 0);
        const policy = await call(policies, 'POST', {
            displayName: policyName,
            isOrganizationDefault: false,
            definition: [
                JSON.stringify({ TokenLifetimePolicy: { Version: 1, AccessTokenLifetime: '00:10:00' } })
            ]
        });
        assert(guid.test(policy.id));
        record.policyId = policy.id;
        record.policyAssigned = false;
        save();
        assert(policy.displayName === policyName && policy.isOrganizationDefault === false);
        await call(assigned + '/$ref', 'POST', { '@odata.id': graph + policies + '/' + policy.id });
        record.policyAssigned = true;
        save();
        await eventually(async () => (await list(assigned)).some((p) => p.id === policy.id));
    } catch (error) {
        if ((error as any).status !== 403 || record.policyAssigned) throw error;
        console.error('Graph denied the optional ten-minute policy. Measure the actual token expiry.');
    }
}
async function removePolicy() {
    if (!record.policyId) return;
    assert(guid.test(record.policyId) && record.fixture?.spId && guid.test(record.fixture.spId));
    const path = policies + '/' + record.policyId;
    const policy = await call(path, 'GET', undefined, true);
    if (!policy) return;
    assert(policy.displayName === policyName && policy.isOrganizationDefault === false);
    const sp = '/servicePrincipals/' + record.fixture.spId;
    const assigned = await list(path + '/appliesTo');
    assert(assigned.every((item) => item.id === record.fixture!.spId));
    if (assigned.length || record.policyAssigned) {
        const principal = await call(sp, 'GET', undefined, true);
        if (principal) {
            check(principal, 'fixture', record.fixture.spId);
            await call(sp + '/tokenLifetimePolicies/' + record.policyId + '/$ref', 'DELETE', undefined, true);
        }
        await eventually(async () => (await list(path + '/appliesTo')).length === 0);
    }
    await remove(path);
    record.policyAssigned = false;
    save();
}
async function remove(path: string) {
    await call(path, 'DELETE', undefined, true);
    await eventually(async () => !(await call(path, 'GET', undefined, true)));
    save();
}
async function cleanup(role: Role) {
    const entry = record[role];
    if (!entry) return;
    assert(guid.test(entry.id) && guid.test(entry.appId) && (!entry.spId || guid.test(entry.spId)));
    for (const [collection, id] of [
        ['servicePrincipals', entry.spId],
        ['applications', entry.id]
    ]) {
        if (!id) continue;
        const path = '/' + collection + '/' + id;
        const item = await call(path, 'GET', undefined, true);
        if (!item) continue;
        check(item, role, id);
        await remove(path);
    }
}
if (mode === 'create') {
    // The lab module checks the tagged Azure group. Directory cleanup also works after group deletion.
    const { callback } = await import('./hook-manager.mts');
    assert((await import('./lab.mts')).tenant === tenant);
    for (const role of roles) {
        assert.equal(
            (await list("/applications?$filter=displayName eq '" + name(role) + "'&$select=id")).length,
            0
        );
    }
    mkdirSync(directory, { recursive: true });
    save(true);
    const fixture = await register('fixture');
    await register('client', {
        web: { redirectUris: [callback] },
        requiredResourceAccess: [
            { resourceAppId: fixture.appId, resourceAccess: [{ id: record.scopeId, type: 'Scope' }] }
        ]
    });
    await register('hook');
    if (option) await shortLifetime();
} else {
    await removePolicy();
    for (const role of ['client', 'hook', 'fixture'] as const) await cleanup(role);
    record.cleaned = true;
    save();
}
console.log(JSON.stringify(record));
