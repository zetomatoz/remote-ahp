// Trusted operator only. Git's destination is the fixture. ACA calls APIM for a decision.
import { strict as assert } from 'node:assert';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { path } from './git-policy.mts';

const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const closed = { defaultAction: 'Deny', trafficInspection: 'Full', rules: [] };

export function identitySettings(miId: string) {
    assert(
        /^\/subscriptions\/[a-f0-9-]+\/resourceGroups\/rg-ahp-pilot-[a-f0-9]{12}\/providers\/Microsoft\.ManagedIdentity\/userAssignedIdentities\/[a-z0-9_-]+$/i.test(
            miId
        )
    );
    return [{ identity: miId, lifecycle: 'None' }];
}

export function verifyIdentitySettings(
    vm: { identitySettings?: { identity: string; lifecycle: string }[] },
    miId: string
) {
    const settings = vm.identitySettings;
    assert(
        settings?.length === 1 &&
            settings[0].identity.toLowerCase() === miId.toLowerCase() &&
            settings[0].lifecycle.toLowerCase() === 'none',
        'Unexpected guest managed identity access.'
    );
}

export function hookPolicy(
    fixture: string,
    tag: string,
    miId: string,
    resource: string,
    hookPath: string,
    mode: 'read' | 'write'
) {
    assert(guid.test(fixture) && /^[a-f0-9]{12}$/.test(tag));
    identitySettings(miId);
    assert(miId.toLowerCase().includes('/resourcegroups/rg-ahp-pilot-' + tag + '/'));
    const subscription = resource === 'subscription';
    assert(
        subscription
            ? hookPath === '/pilot/git'
            : resource.startsWith('api://') && guid.test(resource.slice(6))
    );
    assert(/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(hookPath));
    assert(mode === 'read' || mode === 'write');
    const hookRef = {
        endpoint: 'https://ahpgw' + tag + '.azure-api.net' + hookPath,
        failBehavior: 'Deny',
        timeoutMs: 5000,
        authHeaders: [
            // Only the webhook can receive the disposable APIM proof. Git never references this secret.
            subscription
                ? {
                      name: 'Ocp-Apim-Subscription-Key',
                      operation: 'Set',
                      valueRef: {
                          secretRef: { secretId: 'hook-' + tag, secretKey: 'proof', format: '{value}' }
                      }
                  }
                : {
                      name: 'Authorization',
                      operation: 'Set',
                      valueRef: {
                          managedIdentityRef: {
                              type: 'UserAssigned',
                              identityResourceId: miId,
                              resource,
                              format: 'Bearer {value}'
                          }
                      }
                  }
        ]
    };
    return {
        ...closed,
        rules: ['info/refs', 'git-upload-pack', ...(mode === 'write' ? ['git-receive-pack'] : [])].map(
            (op) => ({
                name: 'fixture-' + op.replace('/', '-'),
                match: {
                    scheme: 'https',
                    host: fixture + '--8080.eastus2.adcproxy.io',
                    methods: [op === 'info/refs' ? 'GET' : 'POST'],
                    path: path + '/' + op,
                    normalizePath: true
                },
                hookRef
            })
        )
    };
}

// ACA may echo both legacy top-level and nested HTTP policy fields. Check both when present.
// Never print a returned policy on failure. A misconfiguration could include literal credentials.
export function verifyHookPolicy(raw: any, expected: ReturnType<typeof hookPolicy> = closed) {
    assert(!raw.validationWarnings?.length);
    for (const extra of [raw.transportRules, raw.tds, raw.postgres]) {
        assert(!extra || (!extra.rules?.length && extra.defaultAction === 'Deny'));
    }
    const sections = raw.http ? [raw.http] : [raw];
    if (raw.http && (raw.defaultAction || raw.rules?.length || raw.hostRules?.length)) sections.push(raw);
    for (const policy of sections) {
        assert(
            policy.defaultAction === 'Deny' &&
                !policy.defaultForward &&
                !policy.hostRules?.length &&
                (policy.trafficInspection ?? 'Full') === 'Full' &&
                (policy.enforcementMode ?? 'Enforced') === 'Enforced'
        );
        assert.equal(policy.rules?.length ?? 0, expected.rules.length);
        for (const [i, { name, match, hookRef }] of expected.rules.entries()) {
            const rule = policy.rules[i];
            const actual = rule.match;
            assert(
                !rule.action &&
                    !rule.proxyActions?.length &&
                    rule.name === name &&
                    actual.host === match.host &&
                    actual.path === match.path &&
                    actual.scheme === 'https' &&
                    actual.normalizePath !== false &&
                    actual.methods?.length === 1 &&
                    actual.methods[0] === match.methods[0]
            );
            const hook = rule.hookRef;
            assert(
                hook?.endpoint === hookRef.endpoint &&
                    hook.failBehavior === 'Deny' &&
                    hook.timeoutMs === hookRef.timeoutMs &&
                    !hook.requestHeaders?.length &&
                    (hook.routingMode ?? 'Default') === 'Default' &&
                    hook.authHeaders?.length === 1
            );
            const header = hook.authHeaders[0];
            const mi = header.valueRef?.managedIdentityRef;
            const auth = hookRef.authHeaders[0];
            assert(
                header.name.toLowerCase() === auth.name.toLowerCase() &&
                    header.operation === 'Set' &&
                    !header.value
            );
            if (auth.valueRef.secretRef) {
                assert(!mi && isDeepStrictEqual(header.valueRef?.secretRef, auth.valueRef.secretRef));
                continue;
            }
            const wanted = auth.valueRef.managedIdentityRef;
            assert(
                !header.valueRef?.secretRef &&
                    mi?.type === 'UserAssigned' &&
                    mi.resource === wanted.resource &&
                    mi.format === wanted.format &&
                    mi.identityResourceId?.toLowerCase() === wanted.identityResourceId.toLowerCase()
            );
        }
    }
}

const sha = /^[a-f0-9]{40}$/;
export function gitCommand(tag: string, fixture: string, op: string) {
    assert(/^[a-f0-9]{12}$/.test(tag) && guid.test(fixture));
    const url = 'https://' + fixture + '--8080.eastus2.adcproxy.io' + path;
    const home = '/opt/hook-client-' + tag;
    const denied = (command: string) => `if failure=$(git ${command} 2>&1); then exit 20; fi
grep -Eiq '(^|[^0-9])403([^0-9]|$)|forbidden' <<<"$failure" || exit 21
echo denied`;
    const operations = {
        'deny-read': denied('ls-remote ' + url),
        clone: `git clone -q ${url} repo
cd repo
test "$(git remote get-url origin)" = "${url}"
git rev-parse HEAD`,
        pull: `old=$(git rev-parse HEAD)
git pull --ff-only -q origin main
test "$old" != "$(git rev-parse HEAD)"
git rev-parse HEAD`,
        'deny-push': denied('push origin HEAD:refs/heads/ahp-pilot'),
        push: `if test "$(git branch --show-current)" = main; then
    git switch -qc ahp-pilot
    echo "synthetic pilot" >>example.txt
    git add example.txt
    git -c user.name=Pilot -c user.email=pilot@example.invalid commit -qm "Fixture change"
fi
test "$(git branch --show-current)" = ahp-pilot
test "$(git rev-parse HEAD^)" = "$(git rev-parse main)"
git push -q origin HEAD:refs/heads/ahp-pilot
test "$(git ls-remote origin refs/heads/ahp-pilot | cut -f1)" = "$(git rev-parse HEAD)"
git rev-parse HEAD`
    };
    assert(Object.hasOwn(operations, op));
    const existing = !['deny-read', 'clone'].includes(op);
    return `set -eu
install -d -m700 -o nobody -g nogroup ${home}
cd ${home}
setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs env -i \\
HOME=${home} PATH=/usr/bin:/bin LANG=C.UTF-8 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \\
GIT_SSL_CAINFO=/usr/local/share/ca-certificates/adc-proxy-ca.crt GIT_TERMINAL_PROMPT=0 bash -seu <<'SCRIPT'
git() { command git -c credential.helper= -c http.followRedirects=false "$@"; }
${
    existing
        ? `cd repo
test "$(git remote get-url origin)" = "${url}"
test "$(git remote get-url --push origin)" = "${url}"`
        : ''
}
${operations[op as keyof typeof operations]}
test ! -e "$HOME/.git-credentials"
SCRIPT`;
}

async function main(args: string[]) {
    const [command, arg, miId, fixture] = args;
    assert(['create', 'delete', 'bind', 'close', 'git'].includes(command));
    const { aca, endpoint, group, profile, providers, request, tag, tenant, version, waitFor } = await import(
        './lab.mts'
    );
    const creating = command === 'create';
    assert(creating ? ['client', 'peer'].includes(arg) : guid.test(arg));
    const settings = identitySettings(miId);
    const roles = ['hook-client', 'hook-peer'];
    const role = 'hook-' + arg;
    const owned = (vm: any, checkRole = creating) => {
        assert(
            vm.labels?.['remote-ahp'] === tag &&
                vm.labels.tenant === tenant &&
                roles.includes(vm.labels.role) &&
                (!checkRole || vm.labels.role === role)
        );
    };
    if (creating || command === 'bind' || command === 'git') {
        const groupInfo = await request(
            providers + 'Microsoft.App/sandboxGroups/' + group + '?api-version=2026-07-01'
        );
        const identities = Object.keys(groupInfo.identity?.userAssignedIdentities ?? {});
        assert(
            groupInfo.tags?.remoteAhpPilot === tag &&
                groupInfo.identity.type === 'UserAssigned' &&
                identities.length === 1 &&
                identities[0].toLowerCase() === miId.toLowerCase() &&
                miId.toLowerCase().startsWith(new URL(providers).pathname.toLowerCase())
        );
    }
    if (creating) {
        const inventory = await aca('sandboxes');
        assert(!inventory.nextLink);
        for (const vm of inventory.value) {
            owned(vm, false);
            assert(vm.labels.role !== role, 'Reconcile previous sandbox before retrying.');
            verifyIdentitySettings(vm, miId);
        }
        console.error('Creating', role, 'in', group);
    }
    const id = creating
        ? (
              await aca('sandboxes', 'POST', {
                  ...profile,
                  labels: { ...profile.labels, role, tenant },
                  lifecycle: {
                      autoDeletePolicy: {
                          ...profile.lifecycle.autoDeletePolicy,
                          deleteIntervalInSeconds: 10800
                      },
                      autoSuspendPolicy: { enabled: false }
                  },
                  identitySettings: settings,
                  sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } }
              })
          ).id
        : arg;
    assert(guid.test(id));
    if (creating) console.error(role, id);
    const route = 'sandboxes/' + id;
    async function remove() {
        const lookup = () => request(endpoint + '/' + route + version, 'GET', undefined, [200, 404]);
        const vm = await lookup();
        if (vm?.id) {
            owned(vm);
            assert.equal(vm.id, id);
            await aca(route, 'DELETE');
        }
        await waitFor(async () => !(await lookup())?.id);
        await request(endpoint + '/' + route + version, 'GET', undefined, [404]);
    }
    async function read() {
        const vm = await aca(route);
        owned(vm);
        assert.equal(vm.id, id);
        if (vm.state === 'Running') verifyIdentitySettings(vm, miId);
        assert(!vm.ports?.length && !vm.connections?.length && !vm.volumes?.length);
        return vm;
    }
    async function setPolicy(policy: ReturnType<typeof hookPolicy>) {
        await aca(route + '/egresspolicy', 'POST', policy);
        verifyHookPolicy((await read()).egressPolicy, policy);
        await pause(6000);
    }
    if (command === 'delete') {
        await remove();
        return { id, removed: true };
    }
    if (creating) {
        try {
            await waitFor(async () => (await read()).state === 'Running');
            const vm = await read();
            assert.equal(vm.state, 'Running');
            const expiry = vm.lifecycle.autoDeletePolicy;
            assert(
                expiry.enabled &&
                    expiry.trigger === 'AfterCreation' &&
                    expiry.deleteIntervalInSeconds === 10800
            );
            verifyHookPolicy(vm.egressPolicy);
            assert.equal((await aca(route + '/ports')).ports.length, 0);
            return { id };
        } catch (error) {
            await remove();
            throw error;
        }
    }
    const vm = await read();
    assert.equal(vm.state, 'Running');
    if (command === 'close') {
        await setPolicy(closed);
        return { id, closed: true };
    }
    assert(guid.test(fixture) && id !== fixture);
    const fixtureRoute = endpoint + 'git/sandboxes/' + fixture;
    const server = await request(fixtureRoute + version);
    assert(
        server.id === fixture &&
            server.state === 'Running' &&
            server.labels?.role === 'hook-fixture' &&
            server.labels['remote-ahp'] === tag &&
            server.labels.tenant === tenant
    );
    const { ports } = await request(fixtureRoute + '/ports' + version);
    assert(
        ports.length === 1 &&
            ports[0].auth.anonymous === true &&
            ports[0].url === 'https://' + fixture + '--8080.eastus2.adcproxy.io'
    );
    if (command === 'bind') {
        const [resource, hookPath, mode] = args.slice(4);
        assert(mode === 'read' || mode === 'write');
        const policy = hookPolicy(fixture, tag, miId, resource, hookPath, mode);
        try {
            await setPolicy(policy);
        } catch (error) {
            await setPolicy(closed);
            throw error;
        }
        return { id, mode, rules: policy.rules.length };
    }
    const [op, expected] = args.slice(4);
    if (op === 'pull' || op === 'clone') assert(sha.test(expected), 'Supply the fixture main commit.');
    const rules = (vm.egressPolicy.http ?? vm.egressPolicy).rules ?? [];
    const ref = rules[0]?.hookRef?.authHeaders?.[0]?.valueRef;
    const audience = ref?.secretRef ? 'subscription' : ref?.managedIdentityRef?.resource;
    verifyHookPolicy(
        vm.egressPolicy,
        rules.length
            ? hookPolicy(fixture, tag, miId, audience, '/pilot/git', rules.length === 3 ? 'write' : 'read')
            : closed
    );
    const result = await aca(route + '/executeShellCommand', 'POST', {
        command: gitCommand(tag, fixture, op)
    });
    if (result.exitCode !== 0) {
        const http = String(result.stderr).match(/(?:error: |HTTP |returned error: )(\d{3})\b/)?.[1];
        throw Error(op + ' failed with exit ' + result.exitCode + (http ? ' HTTP ' + http : ''));
    }
    const output = result.stdout.trim();
    if (op.startsWith('deny-')) {
        assert(output === 'denied');
        return { id, op, denied: true };
    }
    assert(sha.test(output) && (op === 'push' || output === expected));
    return { id, op, commit: output, pushed: op === 'push' ? output : undefined };
}

if (import.meta.main) console.log(JSON.stringify(await main(process.argv.slice(2))));
