// Independent operator readback. Never run commands on an unverified sandbox.
import { strict as assert } from 'node:assert';
import { aca, guid, providers, request, tag, tenant } from './lab.mts';

const [disk, ...users] = process.argv.slice(2);
assert(guid.test(disk) && users.length <= 2);
const inventory = await aca('sandboxes');
assert(!inventory.nextLink);
assert.equal(inventory.value.length, users.length);
const checks = [];
for (const user of users) {
    assert(['alpha', 'beta'].includes(user));
    const mi = await request(
        providers + 'Microsoft.ManagedIdentity/userAssignedIdentities/' + user + '?api-version=2023-01-31'
    );
    assert.equal(mi.tags.remoteAhpPilot, tag);
    const owner = mi.properties.principalId;
    assert(guid.test(owner));
    const owned = inventory.value.filter((vm: { labels: { owner: string } }) => vm.labels.owner === owner);
    assert.equal(owned.length, 1);
    const vm = owned[0];
    assert(guid.test(vm.id));
    assert.equal(vm.state, 'Running');
    assert.equal(vm.labels['remote-ahp'], tag);
    assert.equal(vm.labels.tenant, tenant);
    assert.equal(vm.sourcesRef.diskImage.id, disk);
    assert.equal(vm.sourcesRef.diskImage.isPublic, false);
    assert.equal(vm.lifecycle.autoDeletePolicy.enabled, true);
    assert.equal(vm.lifecycle.autoDeletePolicy.deleteIntervalInSeconds, 3600);
    assert.equal(vm.lifecycle.autoDeletePolicy.trigger, 'AfterCreation');
    assert.equal(vm.connections.length, 0);
    assert.equal(vm.volumes.length, 0);
    assert(!vm.identitySettings?.length);
    for (const p of [vm.egressPolicy, vm.egressPolicy.http]) {
        assert.equal(p.defaultAction, 'Deny');
        assert.equal(p.enforcementMode, 'Enforced');
        assert.equal(p.trafficInspection, 'Full');
        assert(!p.rules?.length && !p.hostRules?.length && !p.defaultForward);
    }
    const path = 'sandboxes/' + vm.id;
    const { ports } = await aca(path + '/ports');
    assert.equal(ports.length, 1);
    const port = ports[0];
    assert.equal(port.url, 'https://' + vm.id + '--8080.eastus2.adcproxy.io');
    assert.equal(port.port, 8080);
    assert.equal(port.protocol, 'Http');
    assert.equal(port.auth.anonymous, false);
    assert(!port.auth.github?.enabled);
    const entra = port.auth.entraId;
    assert.equal(entra.enabled, true);
    assert.deepEqual(entra.tenantIds, [tenant]);
    assert.deepEqual(entra.objectIds, [owner]);
    assert(!entra.emails?.length && !entra.emailSuffixes?.length);
    checks.push({ user, path, url: port.url });
}
assert.equal(new Set(checks.map((c) => c.path)).size, users.length);
const markers = new Set<string>();
for (const { user, path, url } of checks) {
    const exec = async (command: string) => {
        const r = await aca(path + '/executeShellCommand', 'POST', { command });
        assert.equal(r.exitCode, 0);
        return r.stdout.trim();
    };
    // A second marker checks filesystem separation on disk, independent of the HTTP handler.
    const marker = await exec('curl -fsS --max-time 3 http://127.0.0.1:8080/');
    assert(guid.test(marker));
    markers.add(marker);
    console.log(user, 'verified, local .NET marker', marker);
    await exec('printf %s ' + marker + ' > /tmp/ahp-pilot-marker');
    const peer = checks.find((c) => c.url !== url);
    if (peer) {
        const status = await exec('curl -sS -o /dev/null --max-time 5 -w "%{http_code}" ' + peer.url + ' || true');
        console.log(user, 'guest request to peer', status);
        assert(['000', '403'].includes(status));
    }
}
assert.equal(markers.size, checks.length);
for (const { path, user } of checks) {
    const r = await aca(path + '/executeShellCommand', 'POST', {
        command: 'test "$(cat /tmp/ahp-pilot-marker)" = "$(curl -fsS --max-time 3 http://127.0.0.1:8080/)"'
    });
    assert.equal(r.exitCode, 0);
    console.log(user, 'independent file marker verified');
}
console.log('Verified sandbox count', checks.length);
