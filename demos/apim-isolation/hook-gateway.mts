// Operator only. Never accept an identity, target, grant or connection selector from the Git guest.
import { strict as assert } from 'node:assert';
import { aca, endpoint, group, guid, providers, request, service, tag, tenant, version } from './lab.mts';
import { checkAccess, connected, control, removeConnection } from './hook-manager.mts';
import { hookXml } from './hook-policy.mts';
import { verifyIdentitySettings } from './hook-aca.mts';

const [mode, owner, sandbox, fixture, audience, expiry] = process.argv.slice(2);
assert(guid.test(owner));
if (mode === 'remove') {
    await removeConnection(owner);
    console.log('Removed fixture connection and provider.');
} else if (mode === 'status') {
    console.log({ connected: await connected(owner) });
} else {
    assert(mode === 'read' || mode === 'write' || mode === 'deny');
    assert([sandbox, fixture].every((id) => guid.test(id)));
    const subscription = audience === 'subscription';
    assert(subscription || guid.test(audience));
    const client = await aca('sandboxes/' + sandbox);
    const server = await request(endpoint + 'git/sandboxes/' + fixture + version);
    for (const vm of [client, server]) {
        assert(vm.labels?.['remote-ahp'] === tag && vm.labels.tenant === tenant && vm.state === 'Running');
    }
    assert(client.id === sandbox && client.labels.role === 'hook-client');
    assert(server.id === fixture && server.labels.role === 'hook-fixture' && server.labels.owner === owner);
    const mi = await request(
        providers + 'Microsoft.ManagedIdentity/userAssignedIdentities/hook-' + tag + '?api-version=2023-01-31'
    );
    const meta = await request(
        providers + 'Microsoft.App/sandboxGroups/' + group + '?api-version=2026-07-01'
    );
    assert(mi.tags?.remoteAhpPilot === tag && meta.tags?.remoteAhpPilot === tag);
    const ids = Object.keys(meta.identity.userAssignedIdentities);
    assert(ids.length === 1 && ids[0].toLowerCase() === mi.id.toLowerCase());
    const inventory = await aca('sandboxes');
    assert(!inventory.nextLink && inventory.value.length <= 2);
    for (const vm of inventory.value) {
        assert(['hook-client', 'hook-peer'].includes(vm.labels?.role) && vm.labels['remote-ahp'] === tag);
        verifyIdentitySettings(await aca('sandboxes/' + vm.id), mi.id);
    }
    if (mode !== 'deny') {
        await checkAccess(owner);
        assert(await connected(owner));
    }
    const api = '/apis/pilot';
    const op = api + '/operations/git';
    const value = hookXml({
        owner,
        sandbox,
        fixture,
        mode,
        audience,
        tenant,
        run: tag,
        sub: process.env.sub!,
        client: mi.properties.clientId,
        principal: mi.properties.principalId,
        deadline: Number(expiry)
    });
    if (!(await control(api, 'GET', undefined, [200, 404]))?.id) {
        await control(api, 'PUT', {
            properties: {
                displayName: 'Git decision ' + tag,
                path: 'pilot',
                protocols: ['https'],
                subscriptionRequired: subscription
            }
        });
        await control(op, 'PUT', {
            properties: { displayName: 'Git decision', method: 'POST', urlTemplate: '/git' }
        });
    }
    const config = await control(api);
    assert(
        config.properties.displayName === 'Git decision ' + tag &&
            !config.properties.serviceUrl &&
            config.properties.subscriptionRequired === subscription
    );
    const diag = await control(api + '/diagnostics');
    assert(!diag.value.length && !diag.nextLink);
    await control(op + '/policies/policy', 'PUT', { properties: { format: 'xml', value } });
    const probe = await fetch('https://' + service + '.azure-api.net/pilot/git', {
        method: 'POST',
        body: '{}',
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
    });
    assert([200, 401, 403, 404].includes(probe.status));
    if (probe.status === 200) assert(((await probe.json()) as any).decision?.type === 'Deny');
    console.log({ mode, deadline: new Date(Number(expiry)).toISOString(), anonymous: probe.status });
}
