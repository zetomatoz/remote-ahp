// Live lab test. Only the synthetic remote is ever used. The operator executes fixed tests,
// independently checking server refs and ACA state. All access changes go through the user API.
import { strict as assert } from 'node:assert';
import { setTimeout as pause } from 'node:timers/promises';
import { aca, tag, tenant, guid } from './lab.mts';
import { developer, call } from './user.mts';
import { fixturePolicy, path } from './git-policy.mts';

const [workspace, fixture, disk, modeFlag] = process.argv.slice(2);
assert(modeFlag === undefined || modeFlag === '--entra-fixture');
const delegated = modeFlag === '--entra-fixture';
assert([workspace, fixture, disk].every((v) => guid.test(v)) && fixture !== workspace);
const owner = developer.objectId;
const host = fixture + '--8080.eastus2.adcproxy.io';
const url = (delegated ? 'https://ahpgw' + tag + '.azure-api.net/fixture' : 'https://' + host) + path;
const slug = '/' + workspace + '/git/';
const vm = async (id: string) => {
    const instance = await aca('sandboxes/' + id);
    assert(
        instance.id === id &&
            instance.state === 'Running' &&
            instance.labels.owner === owner &&
            instance.labels.tenant === tenant &&
            instance.labels['remote-ahp'] === tag
    );
    return instance;
};
const client = await vm(workspace);
assert(client.sourcesRef.diskImage.id === disk && !client.sourcesRef.diskImage.isPublic);
assert.equal((await aca('diskimages/' + disk)).labels.name, 'ahphost' + tag);
assert.equal((await vm(fixture)).labels.role, 'git-fixture');
const fixturePorts = (await aca('sandboxes/' + fixture + '/ports')).ports;
assert.equal(fixturePorts.length, 1);
assert.equal(fixturePorts[0].url, 'https://' + host);

async function exec(id: string, command: string, label: string) {
    const res = await aca('sandboxes/' + id + '/executeShellCommand', 'POST', { command });
    if (res.exitCode !== 0) {
        const status = String(res.stderr).match(/(?:error: |HTTP |returned error: )(\d{3})\b/);
        throw Error(label + ' failed with exit ' + res.exitCode + (status ? ' HTTP ' + status[1] : ''));
    }
    return String(res.stdout).trim();
}
const repo = async (mode: 'verify' | 'advance' = 'verify') =>
    JSON.parse(
        await exec(
            fixture,
            'cd /opt/ahp-fixture && setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs node /opt/ahp-git-server.mjs ' +
                mode,
            mode
        )
    );
const home = '/home/acadev/fixture-' + tag + '-' + fixture.slice(0, 8);
const run = (label: string, script: string) =>
    exec(
        workspace,
        `cd /workspace && setpriv --reuid=acadev --regid=acadev --clear-groups --no-new-privs env -i \
    HOME=/home/acadev USER=acadev LANG=C.UTF-8 PATH=/usr/local/share/dotnet:/usr/local/bin:/usr/bin:/bin \
    DOTNET_ROOT=/usr/local/share/dotnet DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 \
    GIT_SSL_CAINFO=/usr/local/share/ca-certificates/adc-proxy-ca.crt GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    bash -seu <<'SCRIPT'
git() { command git -c credential.helper= -c http.followRedirects=false "$@"; }
${script}
SCRIPT`,
        label
    );

async function access(mode: 'read' | 'write' | 'close') {
    await call(slug + mode, 'POST', [204]);
    const raw = (await vm(workspace)).egressPolicy;
    const p = raw.http ?? raw;
    assert(
        p.defaultAction === 'Deny' &&
            !p.hostRules?.length &&
            !p.defaultForward &&
            (p.trafficInspection ?? 'Full') === 'Full' &&
            (p.enforcementMode ?? 'Enforced') === 'Enforced'
    );
    const expected = mode === 'close' ? [] : fixturePolicy(fixture, tag, mode === 'write', delegated).rules;
    assert.equal(p.rules?.length ?? 0, expected.length);
    for (const [i, e] of expected.entries()) {
        const r = p.rules[i];
        assert(
            !r.hookRef &&
                !r.proxyActions?.length &&
                r.match.host === e.match.host &&
                r.match.path === e.match.path &&
                r.match.scheme === 'https' &&
                r.match.normalizePath !== false
        );
        assert.deepEqual(r.match.methods, e.match.methods);
        const action = r.action;
        assert(
            action.type === 'Transform' &&
                !action.forward &&
                !action.forwardProxy &&
                !action.host &&
                !action.path &&
                !action.scheme
        );
        assert.equal(action.headers.length, e.action.headers.length);
        for (const [j, h] of e.action.headers.entries()) {
            const a = action.headers[j];
            assert(
                a.name.toLowerCase() === h.name.toLowerCase() &&
                    a.operation === h.operation &&
                    !a.value &&
                    !a.valueRef?.managedIdentityRef
            );
            assert.deepEqual(a.valueRef?.secretRef, h.valueRef?.secretRef);
        }
    }
    await pause(6000);
    console.log('APIM verified', mode, 'rules', expected.length);
}

const denied = (action: string) => `if git ${action} >/dev/null 2>denial.log; then exit 20; fi
grep -Eq '403|forbidden' denial.log || exit 21
rm -f denial.log`;
const sha = /^[0-9a-f]{40}$/;
const before = await repo();
assert(sha.test(before.commit) && !before.pushed);
const output = await run('sample', 'dotnet run --no-build --no-restore');
assert.equal(JSON.parse(output).greeting, 'Hello, world!');
console.log('Live sample', output);
await call('/' + fixture + '/git/read', 'POST', [404]);
await access('close');
await run('closed read', `cd /home/acadev; ${denied('ls-remote ' + url)}`);
console.log('Closed read denied');
let local = '';
try {
    await access('read');
    const cloned = await run(
        'clone',
        `git clone -q ${url} ${home}
cd ${home}
test "$(git remote get-url origin)" = "${url}"
test ! -e "$HOME/.git-credentials"
git rev-parse HEAD`
    );
    assert.equal(cloned, before.commit);
    console.log('Cloned', cloned);
    const advanced = await repo('advance');
    assert(sha.test(advanced.commit) && advanced.commit !== cloned);
    const pulled = await run(
        'pull',
        `cd ${home}
git pull -q --ff-only origin main
git rev-parse HEAD`
    );
    assert.equal(pulled, advanced.commit);
    console.log('Pulled', pulled);
    local = await run(
        'commit',
        `cd ${home}
git switch -qc ahp-pilot
echo "synthetic pilot" >>example.txt
git add example.txt
git -c user.name=Pilot -c user.email=pilot@example.invalid commit -qm "Fixture change"
git rev-parse HEAD`
    );
    assert(sha.test(local) && local !== pulled);
    await run(
        'read-only push',
        `cd ${home}
${denied('push origin HEAD:refs/heads/ahp-pilot')}`
    );
    const state = await repo();
    assert(!state.pushed && !state.requests.receive);
    console.log('Read-only push denied');
    await access('write');
    await run(
        'scratch push',
        `cd ${home}
git push -q origin HEAD:refs/heads/ahp-pilot`
    );
    const final = await repo();
    assert.equal(final.pushed, local);
    assert.equal(final.commit, pulled);
    assert(final.requests.receive === 1 && final.requests.upload >= 2);
    console.log('Pushed and compared scratch ref, main unchanged', local, final.requests);
} finally {
    await access('close');
}
await run(
    'revoked read',
    `cd ${home}
${denied('ls-remote origin')}
${denied('push origin HEAD:refs/heads/ahp-pilot')}
test "$(git rev-parse HEAD)" = "${local}"`
);
assert.equal((await repo()).pushed, local);
console.log('Revoked read and push denied. Local commit intact.');
