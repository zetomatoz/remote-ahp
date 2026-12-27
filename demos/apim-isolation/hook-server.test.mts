// Offline only. A clock in the test child controls the instant of token expiry.
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixtureSource } from './fixture-source.mts';
import { path } from './git-policy.mts';

const owner = randomUUID();
const start = 1900000000;
const nonce = () => randomBytes(32).toString('hex');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
async function fixture(t: TestContext, config: object) {
    const cwd = mkdtempSync(join(tmpdir(), 'ahp-hook-'));
    const clock = (at: number) => writeFileSync(join(cwd, 'clock'), String(at));
    clock(start);
    const server = join(cwd, 'git-server.mjs');
    writeFileSync(server, fixtureSource('git-server.mjs'));
    writeFileSync(join(cwd, 'hook-server.mjs'), fixtureSource('hook-server.mjs'));
    const state = (mode: string) =>
        JSON.parse(execFileSync(process.execPath, [server, mode], { cwd, encoding: 'utf8' }));
    const first = state('init');
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const address = socket.address();
    assert(address && typeof address !== 'string');
    socket.close();
    writeFileSync(join(cwd, 'config.json'), JSON.stringify(config));
    const fakeClock =
        "import {readFileSync} from 'node:fs';Date.now=()=>Number(readFileSync('clock','utf8'))*1000;";
    const child = spawn(
        process.execPath,
        [
            '--import',
            'data:text/javascript,' + encodeURIComponent(fakeClock),
            server,
            'serve-hook',
            'config.json',
            owner,
            String(address.port),
            '127.0.0.1'
        ],
        { cwd, stdio: 'ignore' }
    );
    t.after(() => {
        child.kill();
        rmSync(cwd, { recursive: true, force: true });
    });
    const origin = 'http://127.0.0.1:' + address.port;
    const url = origin + path;
    const refs = async (token: string) =>
        (
            await fetch(url + '/info/refs?service=git-upload-pack', {
                headers: { 'x-pilot-git': 'Bearer ' + token }
            })
        ).status;
    for (let i = 0; i < 50; i++) {
        if ((await refs('invalid').catch(() => 0)) === 403) break;
        await wait(40);
    }
    assert.equal(await refs('invalid'), 403);
    const auth = () => JSON.parse(readFileSync(join(cwd, 'auth.json'), 'utf8'));
    return { origin, url, cwd, clock, first, state, auth, refs };
}

test('fixture refuses a mismatched developer, client, tenant, scope, lifetime or signature', async (t) => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const tenant = randomUUID(),
        audience = randomUUID(),
        client = randomUUID();
    const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'local' }];
    const f = await fixture(t, { kind: 'entra', tenant, audience, client, keys });
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    function token(overrides: object) {
        const input =
            encode({ alg: 'RS256', kid: 'local' }) +
            '.' +
            encode({
                iss: 'https://sts.windows.net/' + tenant + '/',
                aud: 'api://' + audience,
                tid: tenant,
                appid: client,
                scp: 'Git.Access',
                oid: owner,
                ver: '1.0',
                iat: start,
                nbf: start,
                exp: start + 300,
                ...overrides
            });
        return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
    }
    for (const invalid of [
        { oid: randomUUID() },
        { appid: randomUUID() },
        { tid: randomUUID() },
        { iss: 'untrusted' },
        { aud: 'untrusted' },
        { scp: '' },
        { nbf: start + 1 },
        { exp: start }
    ])
        assert.equal(await f.refs(token(invalid)), 403);
    const valid = token({});
    assert.equal(await f.refs(valid + 'invalid'), 403);
    assert.equal(await f.refs(valid), 200);
    f.clock(start + 300);
    assert.equal(await f.refs(valid), 403);
    assert.equal(await f.refs(token({ iat: start + 300, exp: start + 600 })), 200);
    assert(f.auth().last.differentFromFirst && f.auth().last.ownerMatch && f.auth().expired === 2);
});

test('synthetic OAuth requires consent, rotates refresh grants and serves real Git after expiry', async (t) => {
    const client = 'ahpgw000000000000';
    const clientSecret = nonce(),
        consent = nonce();
    const f = await fixture(t, {
        kind: 'synthetic',
        client,
        consentDigest: digest(consent),
        clientDigest: digest(clientSecret)
    });
    const redirect = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + client;
    const authorize = (proof: string, callback = redirect) =>
        fetch(
            f.origin +
                '/oauth/authorize?' +
                new URLSearchParams({
                    client_id: client,
                    redirect_uri: callback,
                    response_type: 'code',
                    state: 'local',
                    scope: 'Git.Access offline_access'
                }),
            { redirect: 'manual', headers: { 'x-pilot-consent': proof } }
        );
    assert.equal((await authorize(nonce())).status, 400);
    assert.equal((await authorize(consent, 'https://untrusted.invalid/')).status, 400);
    const r = await authorize(consent);
    assert.equal(r.status, 302);
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const exchange = (grant: Record<string, string>, secret = clientSecret) =>
        fetch(f.origin + '/oauth/token', {
            method: 'POST',
            body: new URLSearchParams({ client_id: client, client_secret: secret, ...grant })
        });
    const grant = { grant_type: 'authorization_code', code, redirect_uri: redirect };
    assert.equal((await exchange(grant, nonce())).status, 400);
    const first = (await (await exchange(grant)).json()) as Record<string, string>;
    assert.equal((await exchange(grant)).status, 400);
    const git = (token: string, ...args: string[]) =>
        execFileSync('git', args, {
            cwd: f.cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                PATH: process.env.PATH,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_TERMINAL_PROMPT: '0',
                GIT_CONFIG_COUNT: '1',
                GIT_CONFIG_KEY_0: 'http.extraHeader',
                GIT_CONFIG_VALUE_0: 'x-pilot-git: Bearer ' + token
            }
        }).trim();
    git(first.access_token, 'clone', '-q', f.url, 'client');
    assert.equal(git('', '-C', 'client', 'rev-parse', 'HEAD'), f.first.commit);
    const updated = f.state('advance');
    f.clock(start + 300);
    assert.equal(await f.refs(first.access_token), 403);
    const refresh = { grant_type: 'refresh_token', refresh_token: first.refresh_token };
    const second = (await (await exchange(refresh)).json()) as Record<string, string>;
    assert.equal((await exchange(refresh)).status, 400);
    git(second.access_token, '-C', 'client', 'pull', '--ff-only');
    assert.equal(git('', '-C', 'client', 'rev-parse', 'HEAD'), updated.commit);
    git(
        second.access_token,
        '-C',
        'client',
        '-c',
        'user.email=test@invalid',
        '-c',
        'user.name=Pilot',
        'commit',
        '--allow-empty',
        '-m',
        'pilot'
    );
    git(second.access_token, '-C', 'client', 'push', 'origin', 'HEAD:refs/heads/ahp-pilot');
    assert.equal(f.state('verify').pushed, git('', '-C', 'client', 'rev-parse', 'HEAD'));
    const auth = f.auth();
    assert(auth.exchanges === 1 && auth.refreshes === 1 && auth.expired === 1);
    for (const op of [auth.upload, auth.receive]) {
        assert(op.differentFromFirst && op.seenAt >= auth.first.expiresAt && op.seenAt < op.expiresAt);
    }
    for (const secret of [
        clientSecret,
        consent,
        code,
        first.access_token,
        first.refresh_token,
        second.access_token,
        second.refresh_token
    ]) {
        assert(!JSON.stringify(auth).includes(secret));
    }
});
