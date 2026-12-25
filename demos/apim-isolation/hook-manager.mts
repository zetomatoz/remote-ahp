// Trusted operator. Never print OAuth bodies, login links or APIM context variables.
import { strict as assert } from 'node:assert';
import { gateway, guid, request, service, tag, tenant, waitFor } from './lab.mts';

const version = '?api-version=2024-05-01';
export const callback = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + service;
export function provider(owner: string) {
    assert(guid.test(owner));
    return '/authorizationProviders/direct-' + owner;
}
export function connection(owner: string) {
    assert(guid.test(owner));
    return provider(owner) + '/authorizations/owner-' + owner;
}
export async function control(route: string, method = 'GET', body?: object, allowed?: number[]) {
    try {
        return await request(gateway + route + version, method, body, allowed);
    } catch (err) {
        const code = String(err).match(/ (\d{3}) \["([a-zA-Z0-9.]+)"/);
        throw Error(
            'APIM ' + method + ' ' + route.split('/').at(-1) + ' failed ' + (code?.slice(1).join(' ') ?? '')
        );
    }
}
export async function checkGateway() {
    const api = await control('');
    assert(
        api.tags.remoteAhpPilot === tag &&
            api.sku.name === 'Consumption' &&
            api.properties.provisioningState === 'Succeeded' &&
            guid.test(api.identity.principalId)
    );
    assert(api.identity.tenantId === tenant);
    const diag = await control('/diagnostics');
    assert(!diag.value.length && !diag.nextLink);
    return api.identity.principalId as string;
}
export async function createConnection(owner: string, settings: Record<string, string>, entra: boolean) {
    const principal = await checkGateway();
    const route = connection(owner);
    await control(provider(owner), 'GET', undefined, [404]);
    await control(provider(owner), 'PUT', {
        properties: {
            displayName: 'Disposable Git fixture ' + tag,
            identityProvider: entra ? 'aad' : 'oauth2',
            oauth2: { redirectUrl: callback, grantTypes: { authorizationCode: settings } }
        }
    });
    await control(route, 'PUT', {
        properties: { authorizationType: 'OAuth2', oauth2grantType: 'AuthorizationCode' }
    });
    await control(route + '/accessPolicies/' + principal, 'PUT', {
        properties: { objectId: principal, tenantId: tenant }
    });
    await checkAccess(owner);
}
export async function checkAccess(owner: string) {
    const principal = await checkGateway();
    const permissions = await control(connection(owner) + '/accessPolicies');
    assert(
        !permissions.nextLink &&
            permissions.value.length === 1 &&
            permissions.value[0].properties.objectId === principal &&
            permissions.value[0].properties.tenantId === tenant
    );
}
export async function login(owner: string, postLoginRedirectUrl: string) {
    const link = await control(connection(owner) + '/getLoginLinks', 'POST', { postLoginRedirectUrl });
    const url = new URL(link.loginLink);
    assert(
        !url.username &&
            !url.password &&
            url.searchParams.has('data') &&
            [callback + '/login', 'https://logic-apis-eastus2.consent.azure-apim.net/login'].includes(
                url.origin + url.pathname
            )
    );
    return url;
}
export async function connected(owner: string) {
    return (await control(connection(owner))).properties.status === 'Connected';
}
export async function listCredentials(collection = '/authorizationProviders') {
    assert(
        collection === '/authorizationProviders' ||
            /^\/authorizationProviders\/direct-[a-f0-9-]{36}\/authorizations$/.test(collection)
    );
    const entries: string[] = [];
    let page = await control(collection);
    for (let index = 0; index < 32; index++) {
        assert(Array.isArray(page.value));
        entries.push(...page.value.map((entry: any) => entry.name));
        if (!page.nextLink) return entries;
        const next = new URL(page.nextLink);
        assert(
            !next.username &&
                !next.password &&
                next.origin + next.pathname === gateway + collection &&
                next.searchParams.get('api-version') === version.slice('?api-version='.length)
        );
        page = await request(next.href);
    }
    throw Error('Too many Credential Manager pages. Inspect the disposable gateway.');
}
export async function removeConnection(owner: string) {
    await checkGateway();
    const url = connection(owner);
    const item = await control(provider(owner), 'GET', undefined, [200, 404]);
    if (!item?.id) return;
    assert(item.properties.displayName === 'Disposable Git fixture ' + tag);
    if (!(await listCredentials()).includes(provider(owner).split('/').at(-1)!)) return;
    const links = await listCredentials(provider(owner) + '/authorizations');
    assert(links.every((name) => name === 'owner-' + owner));
    for (const [path, collection] of [
        [url, provider(owner) + '/authorizations'],
        [provider(owner), '/authorizationProviders']
    ]) {
        await control(path, 'DELETE', undefined, [200, 202, 204, 404]);
        await waitFor(async () => !(await listCredentials(collection)).includes(path.split('/').at(-1)!), 12);
    }
}
