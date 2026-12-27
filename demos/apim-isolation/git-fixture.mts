// Trusted operator for the isolated Smart HTTP fixture. No Azure DevOps access.
import { strict as assert } from 'node:assert';
import { fixtureSource } from './fixture-source.mts';
import { createHash, randomBytes } from 'node:crypto';
import { aca, endpoint, guid, profile, request, tag, tenant, version, waitFor } from './lab.mts';

const [mode, arg, owner] = process.argv.slice(2);
const developerOid = mode === 'create' ? arg : owner;
assert(guid.test(developerOid));
assert(['create', 'advance', 'verify', 'delete'].includes(mode));
const labels = { ...profile.labels, role: 'git-fixture', tenant, owner: developerOid };
import { fixturePolicy, path } from './git-policy.mts';
const secretKey = 'git';
const folder = '/opt/ahp-fixture';
const unprivileged = 'setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs';
const server = unprivileged + ' node /opt/ahp-git-server.mjs';
const labelCheck = (vm: any) => {
    assert(guid.test(vm.id));
    for (const [key, value] of Object.entries(labels)) assert.equal(vm.labels?.[key], value);
};
if (mode === 'create') {
    const inventory = await aca('sandboxes');
    assert(
        !inventory.nextLink &&
            inventory.value.every(
                (vm: any) => vm.labels?.['remote-ahp'] !== tag || vm.labels?.role !== labels.role
            ),
        'Reconcile previous fixture before retrying.'
    );
}
const id =
    mode === 'create'
        ? (
              await aca('sandboxes', 'POST', {
                  ...profile,
                  labels,
                  sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } }
              })
          ).id
        : arg;
assert(guid.test(id));
const vmPath = 'sandboxes/' + id;
const secretId = 'git-' + tag + '-' + id.slice(0, 8);
const secretPath = 'secrets/' + secretId;
const host = id + '--8080.eastus2.adcproxy.io';
const check = async () => {
    const vm = await aca(vmPath);
    labelCheck(vm);
    assert.equal(vm.id, id);
    return vm;
};
const run = async (command: string) => {
    const result = await aca(vmPath + '/executeShellCommand', 'POST', { command: 'set -eu\n' + command });
    if (result.exitCode !== 0) throw Error('Fixture command failed (' + result.exitCode + ').');
    return result.stdout.trim();
};
async function remove() {
    const vm = await request(endpoint + '/' + vmPath + version, 'GET', undefined, [200, 404]);
    if (vm?.id) {
        labelCheck(vm);
        assert.equal(vm.id, id);
        await aca(vmPath, 'DELETE');
    }
    await request(endpoint + '/' + secretPath + version, 'DELETE', undefined, [204, 404]);
    await request(endpoint + '/' + secretPath + '/keys' + version, 'GET', undefined, [404]);
    await waitFor(
        async () => !(await request(endpoint + '/' + vmPath + version, 'GET', undefined, [200, 404]))?.id
    );
}

async function prepare() {
    const bytes = Buffer.from(fixtureSource('git-server.mjs')).toString('base64');
    // The independent fixture verifies only this short-lived, synthetic value.
    const token = randomBytes(32).toString('hex');
    const digest = createHash('sha256').update(token).digest('hex');
    await waitFor(async () => (await check()).state === 'Running');
    assert.equal((await aca(vmPath + '/ports')).ports.length, 0);
    await request(endpoint + '/' + secretPath + '/keys' + version, 'GET', undefined, [404]);
    // Do not emit service error details on the secret write.
    try {
        await aca(secretPath, 'PUT', { values: { [secretKey]: token } });
    } catch {
        throw Error('Fixture secret write failed.');
    }
    assert.deepEqual((await aca(secretPath + '/keys')).keys, [secretKey]);
    await run(`umask 077
test -x "$(command -v node)"
test -x "$(command -v git)"
install -d -m700 -o nobody -g nogroup ${folder}
printf '%s' '${bytes}' | base64 -d > /opt/ahp-git-server.mjs
chmod 0444 /opt/ahp-git-server.mjs
cd ${folder}
${server} init >/dev/null
nohup ${server} serve ${digest} ${developerOid} </dev/null >/dev/null 2>&1 &
`);
    await waitFor(
        async () =>
            (await run('curl -sS -o /dev/null -w "%{http_code}" --max-time 3 http://127.0.0.1:8080/ || true')) ===
            '403',
        8
    );
    // ACA passes the custom header to the verifier. The application refuses every unauthenticated request.
    await aca(vmPath + '/ports/add', 'POST', { port: 8080, protocol: 'Http', auth: { anonymous: true } });
    const { ports } = await aca(vmPath + '/ports');
    assert.equal(ports.length, 1);
    assert.equal(ports[0].url, 'https://' + host);
    assert.equal(ports[0].auth.anonymous, true);
    await waitFor(async () => {
        const r = await fetch('https://' + host + path + '/info/refs?service=git-upload-pack', {
            redirect: 'error',
            signal: AbortSignal.timeout(7000)
        }).catch(() => undefined);
        return r?.status === 403 && (await r.text()) === 'pilot-denied';
    }, 10);
}

if (mode === 'delete') {
    await remove();
    console.log(JSON.stringify({ id, secretId, removed: true }));
} else {
    if (mode === 'create') {
        console.error('Git fixture sandbox', id);
        try {
            await prepare();
        } catch (err) {
            await remove();
            throw err;
        }
    }
    await check();
    const state = JSON.parse(
        await run('cd ' + folder + '\n' + server + ' ' + (mode === 'advance' ? 'advance' : 'verify'))
    );
    assert(/^[a-f0-9]{40}$/.test(state.commit));
    assert(state.pushed === null || /^[a-f0-9]{40}$/.test(state.pushed));
    console.log(
        JSON.stringify({
            id,
            host,
            secretId,
            developerOid,
            path,
            branch: 'main',
            commit: state.commit,
            pushed: state.pushed,
            requests: state.requests,
            read: fixturePolicy(id, tag, false),
            write: fixturePolicy(id, tag, true)
        })
    );
}
