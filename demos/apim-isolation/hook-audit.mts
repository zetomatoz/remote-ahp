// Read-only checks. Never print credentials, environment variables, Git config or policy bodies.
import { strict as assert } from 'node:assert';
import { aca, endpoint, guid, request, tag, version } from './lab.mts';
import { checkAccess, control } from './hook-manager.mts';
import { hookPolicy, verifyHookPolicy, verifyIdentitySettings } from './hook-aca.mts';

const [owner, client, peer, fixture, identity, audience, mode] = process.argv.slice(2);
assert([owner, client, peer, fixture, audience].every((id) => guid.test(id)));
assert(mode === 'read' || mode === 'deny');
await checkAccess(owner);
for (const suffix of ['', 'git']) {
    const secrets = await request(endpoint + suffix + '/secrets' + version);
    assert(!secrets.nextLink && Array.isArray(secrets.value) && secrets.value.length === 0);
}
const api = '/apis/pilot';
const settings = (await control(api)).properties;
assert(
    settings.displayName === 'Git decision ' + tag && !settings.serviceUrl && !settings.subscriptionRequired
);
const diagnostic = await control(api + '/diagnostics');
assert(!diagnostic.nextLink && !diagnostic.value.length);
const xml = (await control(api + '/operations/git/policies/policy')).properties.value;
assert(
    xml.includes('validate-azure-ad-token') &&
        xml.includes('api://' + audience) &&
        !/<(send-request|forward-request|trace|log-to-eventhub|cache-store|set-backend-service)\b/.test(xml)
);
if (mode === 'read') {
    assert(
        [
            client,
            fixture + '--8080.eastus2.adcproxy.io',
            'direct-' + owner,
            'owner-' + owner,
            'cacheTtlSeconds',
            'get-authorization-context',
            'x-pilot-git'
        ].every((x) => xml.includes(x))
    );
    assert(!xml.includes(peer) && !xml.includes('git-receive-pack'));
} else assert(!xml.includes('get-authorization-context'));
for (const id of [client, peer]) {
    const vm = await aca('sandboxes/' + id);
    assert(
        vm.id === id &&
            vm.labels?.['remote-ahp'] === tag &&
            vm.labels.role === (id === client ? 'hook-client' : 'hook-peer')
    );
    verifyIdentitySettings(vm, identity);
    const access = mode === 'deny' && id === client ? 'write' : 'read';
    verifyHookPolicy(
        vm.egressPolicy,
        hookPolicy(fixture, tag, identity, 'api://' + audience, '/pilot/git', access)
    );
}
const result = await aca('sandboxes/' + client + '/executeShellCommand', 'POST', {
    command: `set -eu
cd /opt/hook-client-${tag}
test ! -e .git-credentials
test ! -e .config/git/credentials
test ! -e .netrc
test ! -e .azure
test ! -e repo/.git/credentials
setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs env -i PATH=/usr/bin:/bin HOME="$PWD" bash -seu <<'CHECK'
cd repo
test "$(git remote get-url origin)" = 'https://${fixture}--8080.eastus2.adcproxy.io/synthetic/team/_git/pilot'
if git config --get-regexp '^(credential|http|url)\\.' >/dev/null; then exit 2; fi
CHECK`
});
assert(result.exitCode === 0, 'Review guest credential paths/configuration.');
console.log(
    JSON.stringify({
        mode,
        clientGroupSecrets: 0,
        fixtureGroupSecrets: 0,
        guestIdentity: 'None',
        webhook: 'managed identity',
        GitCredentialFiles: false,
        gatewayBackend: false,
        connectionReaders: 1
    })
);
