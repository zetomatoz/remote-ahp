import { fixtureSource } from './fixture-source.mts';
// Operator for the direct Smart HTTP fixture. This group has no identity, egress
// or credential store dependency. It must be separate from the Git client group.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
    endpoint,
    group,
    guid,
    profile,
    providers,
    request,
    service,
    tag,
    tenant,
    version,
    waitFor
} from './lab.mts';
import { path } from './git-policy.mts';

const [mode, arg, third, client] = process.argv.slice(2);
const creating = mode === 'create';
const owner = creating ? arg : third;
assert(['create', 'advance', 'verify', 'delete'].includes(mode) && guid.test(owner));
const labels = { ...profile.labels, role: 'hook-fixture', tenant, owner };
const base = endpoint + 'git/sandboxes';
const folder = '/opt/ahp-fixture';
const server =
    'setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs node /opt/git-server.mjs';
const metadata = await request(
    providers + 'Microsoft.App/sandboxGroups/' + group + 'git?api-version=2026-07-01'
);
assert(metadata.tags?.remoteAhpPilot === tag && (!metadata.identity || metadata.identity.type === 'None'));

async function config() {
    if (third || client) {
        assert(guid.test(third) && guid.test(client) && third !== client);
        const result = await fetch('https://login.microsoftonline.com/' + tenant + '/discovery/keys', {
            redirect: 'error',
            signal: AbortSignal.timeout(15000)
        });
        assert(result.ok);
        const { keys } = (await result.json()) as { keys: Array<Record<string, string>> };
        const trusted = keys
            .filter((k) => k.use === 'sig' && k.kty === 'RSA' && k.kid && k.n && k.e)
            .map(({ kid, kty, n, e }) => ({ kid, kty, n, e }));
        assert(trusted.length);
        return { kind: 'entra', audience: third, client, tenant, keys: trusted };
    }
    // Only one-way verifiers reach the remote operator API. Never put input in
    // a command line, error message or ACA secret. Reject incorrect formats.
    try {
        const { consent, clientSecret } = JSON.parse(readFileSync(0, 'utf8'));
        const digest = (s: string) => createHash('sha256').update(s).digest('hex');
        assert([consent, clientSecret].every((s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)));
        assert(consent !== clientSecret);
        return {
            kind: 'synthetic',
            client: service,
            consentDigest: digest(consent),
            clientDigest: digest(clientSecret)
        };
    } catch {
        throw Error('Expected independent synthetic consent and clientSecret on stdin.');
    }
}

const settings = creating ? await config() : undefined;
if (creating) {
    const inventory = await request(base + version);
    assert(
        !inventory.nextLink && !inventory.value.length,
        'Reconcile existing Git fixtures before retrying.'
    );
}
const id = creating
    ? (
          await request(base + version, 'POST', {
              ...profile,
              labels,
              lifecycle: {
                  autoDeletePolicy: { ...profile.lifecycle.autoDeletePolicy, deleteIntervalInSeconds: 10800 },
                  autoSuspendPolicy: { enabled: false }
              },
              sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } }
          })
      ).id
    : arg;
assert(guid.test(id));
const host = id + '--8080.eastus2.adcproxy.io';
const url = base + '/' + id;
const vm = (suffix = '', method = 'GET', body?: object) => request(url + suffix + version, method, body);
function owned(instance: any) {
    assert(instance.id === id && Object.entries(labels).every(([k, v]) => instance.labels?.[k] === v));
}
async function remove() {
    const lookup = () => request(url + version, 'GET', undefined, [200, 404]);
    const instance = await lookup();
    if (instance?.id) {
        owned(instance);
        await vm('', 'DELETE');
    }
    await waitFor(async () => !(await lookup())?.id);
    await request(url + version, 'GET', undefined, [404]);
}
async function running() {
    const instance = await vm();
    owned(instance);
    if (instance.state !== 'Running') return false;
    const policy = instance.egressPolicy?.http ?? instance.egressPolicy;
    assert(
        policy?.defaultAction === 'Deny' &&
            !policy.rules?.length &&
            !policy.hostRules?.length &&
            !policy.defaultForward
    );
    return true;
}
async function exec(command: string) {
    const result = await vm('/executeShellCommand', 'POST', { command: 'set -eu\n' + command });
    if (result.exitCode !== 0) throw Error('Fixture command failed (' + result.exitCode + ').');
    return String(result.stdout).trim();
}
async function prepare() {
    await waitFor(running);
    assert.equal((await vm('/ports')).ports.length, 0);
    for (const file of ['hook-server.mjs', 'git-server.mjs', 'verifier.json'] as const) {
        const data =
            file === 'verifier.json'
                ? JSON.stringify(settings)
                : Buffer.from(fixtureSource(file));
        const compressed = gzipSync(data).toString('base64');
        await exec(`umask 077
printf '%s' '${compressed}' | base64 -d | gzip -d > /opt/${file}
chmod 0444 /opt/${file}`);
    }
    await exec(`umask 077
ulimit -c 0
install -d -m700 -o nobody -g nogroup ${folder}
cd ${folder}
${server} init >/dev/null
nohup ${server} serve-hook /opt/verifier.json ${owner} </dev/null >/dev/null 2>&1 &
`);
    await waitFor(
        async () =>
            (await exec(
                'curl -sS -o /dev/null -w "%{http_code}" --max-time 3 http://127.0.0.1:8080/ || true'
            )) === '403',
        8
    );
    // Permit public traffic to the application verifier only after local denial succeeds.
    await vm('/ports/add', 'POST', { port: 8080, protocol: 'Http', auth: { anonymous: true } });
    const { ports } = await vm('/ports');
    assert(ports.length === 1 && ports[0].url === 'https://' + host && ports[0].auth.anonymous === true);
    await waitFor(async () => {
        const r = await fetch('https://' + host + path + '/info/refs?service=git-upload-pack', {
            redirect: 'error',
            signal: AbortSignal.timeout(7000)
        }).catch(() => undefined);
        return r?.status === 403 && (await r.text()) === 'pilot-denied';
    }, 10);
}

async function inspect() {
    assert(await running());
    const command = server + (mode === 'advance' ? ' advance' : ' verify');
    const status = await exec(`cd ${folder}\n${command}\ncat auth.json\necho\ndate +%s`);
    const [git, auth, timestamp] = status.split('\n');
    const {
        commit,
        pushed,
        requests: { refs, upload, receive }
    } = JSON.parse(git);
    assert([refs, upload, receive].every(Number.isSafeInteger));
    assert(/^[a-f0-9]{40}$/.test(commit) && (pushed === null || /^[a-f0-9]{40}$/.test(pushed)));
    const evidence = JSON.parse(auth);
    const now = Number(timestamp);
    const { kind, exchanges, refreshes, denied, oauthDenied, expired } = evidence;
    assert(['synthetic', 'entra'].includes(kind));
    assert([now, exchanges, refreshes, denied, oauthDenied, expired].every(Number.isSafeInteger));
    function observation(name: string) {
        if (!evidence[name]) return null;
        const { issuedAt, expiresAt, seenAt, ownerMatch, differentFromFirst } = evidence[name];
        assert([issuedAt, expiresAt].every(Number.isSafeInteger));
        if (name === 'issued') return { issuedAt, expiresAt };
        assert(
            Number.isSafeInteger(seenAt) && ownerMatch === true && typeof differentFromFirst === 'boolean'
        );
        return { issuedAt, expiresAt, seenAt, ownerMatch, differentFromFirst };
    }
    const first = observation('first'),
        last = observation('last'),
        issued = observation('issued');
    return {
        id,
        host,
        developerOid: owner,
        path,
        branch: 'main',
        commit,
        pushed,
        requests: { refs, upload, receive },
        auth: {
            kind,
            now,
            exchanges,
            refreshes,
            denied,
            oauthDenied,
            expired,
            first,
            last,
            issued,
            refs: observation('refs'),
            upload: observation('upload'),
            receive: observation('receive'),
            firstExpired: Boolean(first && now >= first.expiresAt),
            waitSeconds: Math.max(0, (first?.expiresAt ?? issued?.expiresAt ?? now) - now),
            renewedAfterExpiry: Boolean(first && last?.differentFromFirst && last.seenAt >= first.expiresAt)
        }
    };
}

if (mode === 'delete') {
    await remove();
    console.log(JSON.stringify({ id, removed: true }));
} else if (creating) {
    console.error('Git webhook fixture sandbox', id);
    try {
        await prepare();
        console.log(JSON.stringify(await inspect()));
    } catch (error) {
        await remove();
        throw error;
    }
} else {
    console.log(JSON.stringify(await inspect()));
}
