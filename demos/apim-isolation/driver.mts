// ACI runs the disposable clients, never the provisioning code. The clients receive test IDs,
// no operator credentials, and no permission to update their own container group.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { providers, request, tag, waitFor, guid, endpoint, version, service, tenant } from './lab.mts';

const [mode, user, aud, disk] = process.argv.slice(2);
assert(
    ['alpha', 'beta'].includes(user) &&
        ['create', 'cross', 'remove'].includes(mode) &&
        guid.test(aud) &&
        guid.test(disk)
);
const peer = user === 'alpha' ? 'beta' : 'alpha';
const identityFor = async (who: string) => {
    const mi = await request(
        providers + 'Microsoft.ManagedIdentity/userAssignedIdentities/' + who + '?api-version=2023-01-31'
    );
    assert.equal(mi.tags.remoteAhpPilot, tag);
    assert(guid.test(mi.properties.principalId) && guid.test(mi.properties.clientId));
    return mi;
};
const identity = await identityFor(user);
const other = await identityFor(peer);
const container = providers + 'Microsoft.ContainerInstance/containerGroups/';
const apiVersion = '?api-version=2023-05-01';
const logs = async (name: string) =>
    (await request(container + name + '/containers/client/logs' + apiVersion)).content as string;
async function original(who: string) {
    const log = await logs('create-' + who);
    const id = log.match(/^sandbox (\S+)/m)?.[1];
    const marker = log.match(/^marker (\S+)/m)?.[1];
    assert(id && guid.test(id) && marker && guid.test(marker));
    return { id, marker, host: 'https://' + id + '--8080.eastus2.adcproxy.io' };
}
const args = [mode];
if (mode !== 'create') {
    const a = await original(user);
    const b = await original(peer);
    assert(a.id !== b.id && a.marker !== b.marker);
    args.push(a.id, b.id, a.host, b.host, disk, tag, other.properties.principalId, tenant, a.marker);
}
const name = mode + '-' + user;
const path = container + name + apiVersion;
const source = readFileSync(new URL('client.mjs', import.meta.url), 'utf8');
const command = [
    'node',
    '--input-type=module',
    '-e',
    source,
    identity.properties.clientId,
    aud,
    'https://' + service + '.azure-api.net/pilot',
    endpoint,
    version,
    identity.properties.principalId,
    tenant,
    ...args
];
const image =
    'mcr.microsoft.com/azurelinux/base/nodejs@sha256:71e1e7195cc8811513b5a82f8baea5af24f29ca8bfe7af4b1b8e9e4b96930a93';
// A reused client name could replay a create or overwrite the evidence from a previous run.
await request(path, 'GET', undefined, [404]);
await request(path, 'PUT', {
    location: 'eastus2',
    tags: { remoteAhpPilot: tag },
    identity: { type: 'UserAssigned', userAssignedIdentities: { [identity.id]: {} } },
    properties: {
        osType: 'Linux',
        restartPolicy: 'Never',
        containers: [
            {
                name: 'client',
                properties: {
                    image,
                    command,
                    resources: { requests: { cpu: 1, memoryInGB: 1 } }
                }
            }
        ]
    }
});
await waitFor(async () => {
    const current = await request(path);
    const state = current.properties.containers[0].properties.instanceView;
    if (current.properties.provisioningState === 'Failed') throw Error(JSON.stringify(state?.events?.slice(-2)));
    if (state?.currentState?.state !== 'Terminated') return false;
    const report = await logs(name);
    console.log(user, report);
    assert.equal(state.currentState.exitCode, 0);
    assert(report.includes({ create: 'marker ', cross: 'stable marker ', remove: 'gone 404' }[mode]!));
    return true;
}, 90);
