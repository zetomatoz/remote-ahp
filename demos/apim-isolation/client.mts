// Executed in an isolated container with exactly one unprivileged managed identity.
import { strict as assert } from 'node:assert';
import { setTimeout as pause } from 'node:timers/promises';

const [
    clientId,
    audience,
    gateway,
    group,
    version,
    callerId,
    callerTenant,
    mode,
    own,
    peer,
    ownHost,
    peerHost,
    disk,
    run,
    otherOid,
    tenant,
    originalMarker
] = process.argv.slice(1);
assert(['create', 'cross', 'remove'].includes(mode));
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
assert(guid.test(callerId) && guid.test(callerTenant));
async function getToken(resource: string): Promise<string> {
    const uri = new URL('http://169.254.169.254/metadata/identity/oauth2/token');
    uri.search = new URLSearchParams({ 'api-version': '2018-02-01', client_id: clientId, resource }).toString();
    const res = await fetch(uri, {
        headers: { Metadata: 'true' },
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw Error('Token request failed for ' + resource + ' with ' + res.status);
    const data = await res.json();
    assert(data.access_token);
    return data.access_token;
}
const caller = await getToken('api://' + audience);
const management = await getToken('https://management.azuredevcompute.io');
const ingress = await getToken('https://auth.adcproxy.io');
async function call(label: string, url: string, token: string | null, expected: number[], method = 'GET', body?: object, headers: Record<string, string> = {}) {
    const result = await fetch(url, {
        method,
        body: body && JSON.stringify(body),
        headers: {
            ...headers,
            ...(body && { 'Content-Type': 'application/json' }),
            ...(token && { Authorization: 'Bearer ' + token })
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(33000)
    });
    console.log(label, result.status);
    assert(expected.includes(result.status), label);
    return result.status === 204 ? '' : await result.text();
}
const api = gateway + '/sandboxes';
const show = async (id: string) => JSON.parse(await call('owner status', api + '/' + id, caller, [200])).state;
const probe = async (host: string) => {
    assert(/^https:\/\/[a-z0-9-]+\.eastus2\.adcproxy\.io\/?$/.test(host));
    const result = await call('own ingress', host, ingress, [200]);
    assert(guid.test(result));
    return result;
};
if (mode === 'create') {
    await call('unauthenticated', api, null, [401], 'POST');
    await call('payload override', api, caller, [400], 'POST', { labels: { owner: 'invalid' } });
    await call('header override', api, caller, [400], 'POST', undefined, { 'X-Owner': 'invalid' });
    await call('query override', api + '?owner=invalid', caller, [400], 'POST');
    const { id } = JSON.parse(await call('create', api, caller, [201], 'POST'));
    assert(guid.test(id));
    console.log('sandbox', id);
    for (let i = 0; i < 30; i++) {
        if ((await show(id)) === 'Running') break;
        await pause(2000);
    }
    let ports;
    for (let i = 0; i < 12; i++) {
        const out = await call('activate', api + '/' + id + '/activate', caller, [200, 409], 'POST');
        if (out) {
            ports = JSON.parse(out).ports;
            break;
        }
        await pause(2500);
    }
    assert.equal(ports?.length, 1);
    const { auth, url, protocol, port } = ports[0];
    assert.equal(url, 'https://' + id + '--8080.eastus2.adcproxy.io');
    assert.equal(protocol, 'Http');
    assert.equal(port, 8080);
    assert.equal(auth.anonymous, false);
    assert(!auth.github?.enabled);
    assert.equal(auth.entraId.enabled, true);
    assert.deepEqual(auth.entraId.tenantIds, [callerTenant]);
    assert.deepEqual(auth.entraId.objectIds, [callerId]);
    assert(!auth.entraId.emails?.length && !auth.entraId.emailSuffixes?.length);
    console.log('endpoint', ports[0].url);
    await pause(4000);
    console.log('marker', await probe(ports[0].url));
}
if (mode === 'cross') {
    assert(guid.test(own) && guid.test(peer) && own !== peer);
    assert.equal(await show(own), 'Running');
    for (const [method, suffix] of [
        ['GET', ''],
        ['POST', '/activate'],
        ['DELETE', '']
    ]) {
        const out = await call('peer ' + method, api + '/' + peer + suffix, caller, [404], method);
        assert.equal(out, '');
    }
    const raw = (label: string, path: string, method?: string, body?: object, query = '') =>
        call('direct ' + label, group + '/sandboxes' + path + version + query, management, [403], method, body);
    assert(guid.test(disk) && guid.test(otherOid) && guid.test(tenant));
    await raw('create with copied labels', '', 'POST', {
        labels: { 'remote-ahp': run, owner: otherOid, tenant },
        ports: [],
        sourcesRef: { diskImage: { id: disk, isPublic: false } },
        resources: { cpu: '2000m', memory: '4096Mi' },
        egressPolicy: { defaultAction: 'Deny' },
        lifecycle: { autoDeletePolicy: { enabled: true, deleteIntervalInSeconds: 3600, trigger: 'AfterCreation' } }
    });
    await raw('list', '');
    await raw('own', '/' + own);
    await raw('peer', '/' + peer);
    await raw('port list', '/' + peer + '/ports');
    await raw('files', '/' + peer + '/files/list', 'GET', undefined, '&path=%2Fopt%2Fahp');
    await raw('port change', '/' + peer + '/ports/add', 'POST', {
        port: 8081,
        protocol: 'Http',
        auth: { anonymous: false, entraId: { enabled: true, tenantIds: [tenant], objectIds: [otherOid] } }
    });
    await raw('command', '/' + peer + '/executeShellCommand', 'POST', { command: 'true' });
    await raw('policy', '/' + peer + '/egresspolicy', 'POST', { defaultAction: 'Deny' });
    await raw('snapshot', '/' + peer + '/snapshot', 'POST', { labels: { test: 'peer-denial' } });
    await raw('remove', '/' + peer, 'DELETE');
    assert(/^https:\/\/[a-z0-9-]+\.eastus2\.adcproxy\.io\/?$/.test(peerHost) && peerHost !== ownHost);
    const first = await probe(ownHost);
    await call('peer ingress', peerHost, ingress, [403]);
    await call('anonymous ingress', ownHost, null, [401]);
    const again = await probe(ownHost);
    assert.equal(again, originalMarker);
    assert.equal(first, again);
    console.log('stable marker', again);
}
if (mode === 'remove') {
    assert(guid.test(own));
    assert.equal(await show(own), 'Running');
    assert.equal(await probe(ownHost), originalMarker);
    console.log('before deletion', originalMarker);
    await call('delete own', api + '/' + own, caller, [204], 'DELETE');
    await pause(3000);
    await call('gone', api + '/' + own, caller, [404]);
}
