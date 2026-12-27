// Operator-only disposable lab. Export sub, run, tenant, alpha (CLI operator oid) and beta.
// Run apps, grants and provider in order. Cleanup and gone concern Entra only, even after RG removal.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

const roles = ['middle', 'client', 'hook'] as const;
type Role = (typeof roles)[number];
type Registration = { id: string; appId: string; sp?: string };
type Directory = {
    tag: string; sub: string; tenant: string; users: [string, string]; scope: string; check: string;
    apps: Partial<Record<Role, Registration>>;
};
type Identity = { id: string; appId: string; tags: string[]; displayName: string };
type Scope = { id: string; value: string; type: string; isEnabled: boolean };
type Application = Identity & {
    signInAudience: string; requiredResourceAccess: unknown[]; identifierUris: string[];
    web: { redirectUris: string[] }; spa: { redirectUris: string[] }; publicClient: { redirectUris: string[] };
    api: { requestedAccessTokenVersion: number; oauth2PermissionScopes: Scope[]; preAuthorizedApplications: unknown[] };
    passwordCredentials: { displayName: string }[];
};
type Grant = { id: string; clientId: string; resourceId: string; consentType: string; principalId: string; scope: string };
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const isId = (v: unknown): v is string => typeof v === 'string' && guid.test(v);
const cli = '04b07795-8ddb-461a-bbee-02f9e1bf7b46';
const cognitive = '7d312290-28c8-473c-a0ed-8e53749b6d6d';
const delegated = '5f1e8914-a52b-429f-9324-91b92b81adaf';
const provider = '/authorizationProviders/obo';
const credentials = provider + '/authorizations/dev-';

function journal(create: boolean) {
    const { sub, run, tenant, alpha, beta } = process.env;
    assert(run && /^[a-f0-9]{12}$/.test(run) && isId(sub) && isId(tenant));
    assert(isId(alpha) && isId(beta) && alpha !== beta);
    const base = new URL('../../tests/results/', import.meta.url);
    const directory = new URL('obo-' + run + '/', base);
    const file = new URL('directory.json', directory);
    if (create) mkdirSync(base, { recursive: true, mode: 0o700 });
    assert(lstatSync(new URL('../../tests/results', import.meta.url)).isDirectory());
    if (create && !existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
    assert(lstatSync(new URL('obo-' + run, base)).isDirectory());
    const initial = !existsSync(file);
    assert(create || !initial);
    if (!initial) assert(lstatSync(file).isFile());
    const state: Directory = initial
        ? { tag: run, sub, tenant, users: [alpha, beta], scope: randomUUID(), check: randomUUID(), apps: {} }
        : JSON.parse(readFileSync(file, 'utf8'));
    assert(state.tag === run && state.sub === sub && state.tenant === tenant);
    assert.deepEqual(state.users, [alpha, beta]);
    assert(isId(state.scope) && isId(state.check) && state.scope !== state.check);
    assert.deepEqual(Object.keys(state).sort(), ['apps', 'check', 'scope', 'sub', 'tag', 'tenant', 'users']);
    assert(state.apps && !Array.isArray(state.apps) && typeof state.apps === 'object');
    for (const [role, app] of Object.entries(state.apps)) {
        assert(roles.some(r => r === role) && isId(app.id) && isId(app.appId));
        assert(app.sp === undefined || isId(app.sp));
        assert(Object.keys(app).every(k => ['id', 'appId', 'sp'].includes(k)));
    }
    function save(first = false) {
        const target = first ? file : new URL('directory.' + randomUUID() + '.tmp', directory);
        writeFileSync(target, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
        if (!first) renameSync(target, file);
    }
    return { state, initial, save };
}

async function graph(state: Directory) {
    function account<T>(...args: string[]): T {
        return JSON.parse(execFileSync('az', ['account', ...args, '--subscription', state.sub, '-o', 'json'], {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000
        }));
    }
    const current = account<{ id: string; tenantId: string; environmentName: string; user: { type: string } }>('show');
    assert(current.id === state.sub && current.tenantId === state.tenant &&
        current.environmentName === 'AzureCloud' && current.user.type === 'user');
    const auth = account<{ subscription: string; tenant: string; tokenType: string; accessToken: string }>(
        'get-access-token', '--resource-type', 'ms-graph'
    );
    assert(auth.subscription === state.sub && auth.tenant === state.tenant && auth.tokenType === 'Bearer' && auth.accessToken);
    async function api<T>(path: string, method = 'GET', body?: object, allowGone = false): Promise<T> {
        const response = await fetch('https://graph.microsoft.com/v1.0' + path, {
            method, signal: AbortSignal.timeout(30_000), redirect: 'error',
            headers: { Authorization: 'Bearer ' + auth.accessToken, 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body)
        });
        if ((allowGone && response.status === 404) || response.status === 204) return undefined as T;
        assert(response.ok);
        const result = await response.json() as T & { '@odata.nextLink'?: string };
        assert(!result['@odata.nextLink']);
        return result;
    }
    assert((await api<{ id: string }>('/me?$select=id')).id === state.users[0]);
    return api;
}

async function pilot(create = false) {
    const { state, initial, save } = journal(create);
    const api = await graph(state);
    const { tag, tenant, users, apps } = state;
    const marker = 'remote-ahp-obo-' + tag;
    const name = (role: Role) => 'Remote AHP DEV OBO ' + role + ' ' + tag;
    const callback = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/ahpgw' + tag;
    const list = async <T,>(path: string) => (await api<{ value: T[] }>(path)).value;
    const lookup = <T,>(path: string) => api<T | undefined>(path, 'GET', undefined, true);
    const grants = (id: string) => list<Grant>("/oauth2PermissionGrants?$filter=clientId eq '" + id + "'");
    const principal = (appId: string) => list<Identity>("/servicePrincipals?$filter=appId eq '" + appId + "'");
    function verify(obj: Identity, role: Role, id: string) {
        assert(obj.id === id && obj.appId === apps[role]?.appId && obj.displayName === name(role) && obj.tags.includes(marker));
    }
    function registered(role: Role) {
        const entry = apps[role];
        assert(entry && isId(entry.sp));
        return { ...entry, sp: entry.sp };
    }
    function options(role: Role) {
        function access(resourceAppId: string, id: string) {
            return [{ resourceAppId, resourceAccess: [{ id, type: 'Scope' }] }];
        }
        if (role === 'client')
            return { web: { redirectUris: [callback] }, requiredResourceAccess: access(registered('middle').appId, state.scope) };
        return { requiredResourceAccess: role === 'middle' ? access(cognitive, delegated) : [] };
    }
    async function application(role: Role, configure = false) {
        const entry = apps[role];
        assert(entry);
        const path = '/applications/' + entry.id;
        let config = await api<Application>(path);
        verify(config, role, entry.id);
        assert(config.signInAudience === 'AzureADMyOrg');
        assert.deepEqual(config.requiredResourceAccess, options(role).requiredResourceAccess);
        assert.deepEqual(config.web.redirectUris, role === 'client' ? [callback] : []);
        assert(!config.spa.redirectUris.length && !config.publicClient.redirectUris.length);
        assert(config.passwordCredentials.every(c => c.displayName === marker));
        const hook = role === 'hook';
        const id = hook ? state.check : state.scope;
        const value = hook ? 'Pilot.Check' : 'Inference.Use';
        const preAuthorizedApplications = hook ? [{ appId: cli, delegatedPermissionIds: [state.check] }] : [];
        if (role !== 'client' && configure && !config.identifierUris.length) {
            assert(!config.api.oauth2PermissionScopes.length && !config.api.preAuthorizedApplications.length);
            const desc = hook ? 'Check disposable pilot status' : 'Authorize the temporary DEV Foundry inference pilot';
            await api(path, 'PATCH', {
                identifierUris: ['api://' + entry.appId],
                api: { requestedAccessTokenVersion: 1, oauth2PermissionScopes: [{
                    id, value, type: 'User', isEnabled: true, userConsentDisplayName: desc, userConsentDescription: desc,
                    adminConsentDisplayName: desc, adminConsentDescription: desc
                }] }
            });
            await pause(3000);
            config = await api<Application>(path);
        }
        assert.deepEqual(config.identifierUris, role === 'client' ? [] : ['api://' + entry.appId]);
        const scopes = config.api.oauth2PermissionScopes;
        if (role === 'client') assert(!scopes.length);
        else assert(config.api.requestedAccessTokenVersion === 1 && scopes.length === 1 &&
            scopes[0]?.id === id && scopes[0].value === value && scopes[0].isEnabled && scopes[0].type === 'User');
        if (configure && hook && !config.api.preAuthorizedApplications.length) {
            await api(path, 'PATCH', { api: { preAuthorizedApplications } });
            await pause(2000);
            config = await api<Application>(path);
        }
        assert.deepEqual(config.api.preAuthorizedApplications, preAuthorizedApplications);
        return config;
    }
    async function register() {
        if (initial) save(true);
        for (const role of roles) {
            let entry = apps[role];
            if (!entry) {
                assert(!(await list("/applications?$filter=displayName eq '" + name(role) + "'&$select=id")).length);
                const obj = await api<Identity>('/applications', 'POST', {
                    displayName: name(role), signInAudience: 'AzureADMyOrg', tags: [marker], ...options(role)
                });
                assert(isId(obj.id) && isId(obj.appId));
                apps[role] = entry = { id: obj.id, appId: obj.appId };
                save();
                await pause(3000);
            }
            await application(role, true);
            if (!entry.sp) {
                const existing = await principal(entry.appId);
                assert(existing.length <= 1);
                const sp = existing[0] ?? await api<Identity>('/servicePrincipals', 'POST', { appId: entry.appId, tags: [marker] });
                assert(isId(sp.id));
                verify(sp, role, sp.id);
                entry.sp = sp.id;
                save();
                await pause(2000);
            }
            const id = registered(role).sp;
            verify(await api<Identity>('/servicePrincipals/' + id), role, id);
            console.log(role, 'verified');
        }
    }
    async function cognitiveId() {
        const sp = await api<{ id: string; appId: string; oauth2PermissionScopes: Scope[] }>(
            "/servicePrincipals(appId='" + cognitive + "')?$select=id,appId,oauth2PermissionScopes"
        );
        assert(isId(sp.id) && sp.appId === cognitive &&
            sp.oauth2PermissionScopes.some(s => s.id === delegated && s.value === 'user_impersonation' && s.isEnabled));
        return sp.id;
    }
    function checkGrant(grant: Grant, clientId: string, resourceId: string, scope: string) {
        assert(grant.clientId === clientId && grant.resourceId === resourceId && grant.scope === scope &&
            grant.consentType === 'Principal' && users.includes(grant.principalId) &&
            typeof grant.id === 'string' && /^[\w-]+={0,2}$/.test(grant.id));
    }
    async function personalGrants(add: boolean) {
        for (const role of roles) {
            const { sp } = registered(role);
            await application(role);
            verify(await api<Identity>('/servicePrincipals/' + sp), role, sp);
        }
        const resources = { client: registered('middle').sp, middle: await cognitiveId() };
        for (const role of ['client', 'middle'] as const) {
            const scope = role === 'client' ? 'Inference.Use' : 'user_impersonation';
            const clientId = registered(role).sp;
            const resourceId = resources[role];
            const existing = await grants(clientId);
            for (const grant of existing) checkGrant(grant, clientId, resourceId, scope);
            for (const principalId of users) {
                if (existing.some(g => g.principalId === principalId)) continue;
                assert(add);
                const grant = await api<Grant>('/oauth2PermissionGrants', 'POST', {
                    clientId, resourceId, consentType: 'Principal', principalId, scope
                });
                checkGrant(grant, clientId, resourceId, scope);
                assert(grant.principalId === principalId);
            }
        }
    }
    async function password(role: 'middle' | 'client') {
        const app = await application(role);
        assert(app.passwordCredentials.length < 3);
        const result = await api<{ secretText: string }>('/applications/' + app.id + '/addPassword', 'POST', {
            passwordCredential: { displayName: marker, endDateTime: new Date(Date.now() + 5 * 3600_000).toISOString() }
        });
        assert(result.secretText);
        return result.secretText;
    }
    async function gateway() {
        // Import only for activation. Retiring the pilot must work after resource group deletion.
        const lab = await import('./lab.mts');
        const cm = await import('./hook-manager.mts');
        assert(lab.tenant === tenant && lab.tag === tag && cm.callback === callback);
        const principalId = await cm.checkGateway();
        return { control: cm.control, principalId };
    }
    async function connections(setup: boolean) {
        const { control, principalId } = await gateway();
        await personalGrants(false);
        const secret = '/namedValues/obo-secret';
        if (setup && !(await control(secret, 'GET', undefined, [200, 404]))?.id) {
            await control(secret, 'PUT', { properties: { displayName: 'obo-secret', secret: true, value: await password('middle') } });
        }
        const value = (await control(secret)).properties;
        assert(value.displayName === 'obo-secret' && value.secret === true);
        const clientId = registered('client').appId;
        const resourceUri = 'api://' + registered('middle').appId;
        if (setup && !(await control(provider, 'GET', undefined, [200, 404]))?.id) {
            await control(provider, 'PUT', { properties: {
                displayName: marker, identityProvider: 'aad', oauth2: { redirectUrl: callback,
                    grantTypes: { authorizationCode: { clientId, clientSecret: await password('client'), resourceUri, tenantId: tenant } }
                }
            } });
        }
        const props = (await control(provider)).properties;
        const auth = props.oauth2.grantTypes.authorizationCode;
        assert(props.displayName === marker && props.identityProvider === 'aad' && props.oauth2.redirectUrl === callback &&
            auth.clientId === clientId && auth.resourceUri === resourceUri && auth.tenantId === tenant);
        for (const owner of users) {
            const path = credentials + owner;
            if (setup && !(await control(path, 'GET', undefined, [200, 404]))?.id) {
                await control(path, 'PUT', { properties: { authorizationType: 'OAuth2', oauth2grantType: 'AuthorizationCode' } });
            }
            const perms = path + '/accessPolicies';
            if (setup && !(await control(perms)).value.length)
                await control(perms + '/' + principalId, 'PUT', { properties: { objectId: principalId, tenantId: tenant } });
            const p = await control(perms);
            assert(!p.nextLink && p.value.length === 1 && p.value[0].properties.objectId === principalId &&
                p.value[0].properties.tenantId === tenant);
            if (setup) console.log(owner === users[0] ? 'alpha' : 'beta',
                (await control(path)).properties.status === 'Connected' ? 'Connected' : 'Login needed');
        }
        return { control, callback };
    }
    async function retire(checkOnly: boolean) {
        for (const role of ['client', 'middle', 'hook'] as const) {
            const entry = apps[role];
            if (!entry) continue;
            const path = '/applications/' + entry.id;
            const app = await lookup<Identity>(path);
            if (app) verify(app, role, entry.id);
            const matches = await principal(entry.appId);
            assert(matches.length <= 1);
            const id = entry.sp ?? matches[0]?.id;
            if (id) {
                assert(isId(id) && matches.every(sp => sp.id === id));
                const target = '/servicePrincipals/' + id;
                const sp = await lookup<Identity>(target);
                if (sp) verify(sp, role, id);
                // Graph returns 404 for a clientId filter once that principal is gone.
                // Confirm absence independently via each consented user's grant index.
                const permissions = sp ? await grants(id) : [];
                if (!sp) {
                    for (const user of users) {
                        const rows = await list<{clientId:string}>('/users/' + user + '/oauth2PermissionGrants?$select=clientId');
                        assert(!rows.some(g => g.clientId === id));
                    }
                }
                if (checkOnly) assert(!sp && !matches.length && !permissions.length);
                if (permissions.length) {
                    assert(sp && role !== 'hook');
                    const resource = role === 'client' ? registered('middle').sp : await cognitiveId();
                    for (const g of permissions)
                        checkGrant(g, id, resource, role === 'client' ? 'Inference.Use' : 'user_impersonation');
                    for (const g of permissions)
                        await api('/oauth2PermissionGrants/' + encodeURIComponent(g.id), 'DELETE', undefined, true);
                }
                if (sp) await api(target, 'DELETE', undefined, true);
            }
            if (checkOnly) assert(!app);
            else if (app) await api(path, 'DELETE', undefined, true);
            console.log(role, checkOnly ? 'absence verified' : 'retirement requested');
        }
    }
    return { users, register, gateway, personalGrants, connections, retire };
}

export async function loginSession(label: 'alpha' | 'beta') {
    assert(label === 'alpha' || label === 'beta');
    const lab = await pilot();
    const { control, callback } = await lab.connections(false);
    const path = credentials + lab.users[label === 'alpha' ? 0 : 1];
    return {
        connected: async () => (await control(path)).properties.status === 'Connected',
        async url(postLoginRedirectUrl: string) {
            const redirect = new URL(postLoginRedirectUrl);
            assert(redirect.origin === 'http://127.0.0.1:' + redirect.port && !redirect.username && !redirect.password &&
                !redirect.search && !redirect.hash && /^\/[0-9a-f-]{36}\/return$/.test(redirect.pathname));
            const login = await control(path + '/getLoginLinks', 'POST', { postLoginRedirectUrl });
            const target = new URL(login.loginLink);
            assert(!target.username && !target.password && target.searchParams.has('data') &&
                [callback + '/login', 'https://logic-apis-eastus2.consent.azure-apim.net/login'].includes(target.origin + target.pathname));
            return target.href;
        }
    };
}

async function main(action: string) {
    assert(process.argv.length === 3 && ['apps', 'grants', 'provider', 'cleanup', 'gone'].includes(action));
    const lab = await pilot(action === 'apps');
    if (action === 'cleanup' || action === 'gone') return lab.retire(action === 'gone');
    if (action === 'provider') return lab.connections(true);
    await lab.gateway();
    if (action === 'apps') return lab.register();
    await lab.personalGrants(true);
    console.log('Both personal grants verified for each developer.');
}

if (import.meta.main) {
    main(process.argv[2] ?? '').catch(() => {
        console.error('OBO enrollment failed. Verify the tagged pilot, operator, scopes and recovery file before retrying.');
        process.exitCode = 1;
    });
}
