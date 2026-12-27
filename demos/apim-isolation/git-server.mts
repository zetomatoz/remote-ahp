// Disposable Git Smart HTTP fixture. The server receives a synthetic credential
// from the ACA proxy and has only its verifier at rest. Never log requests.
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [mode, verifier, principal, port = '8080', host = '0.0.0.0'] = process.argv.slice(2);
const env = {
    PATH: process.env.PATH,
    HOME: process.cwd(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0'
};
const git = (...args: string[]) => execFileSync('git', args, { env, encoding: 'utf8' }).trim();
const repo = 'pilot.git';
const root = '/synthetic/team/_git/pilot';
if (mode === 'init' || mode === 'advance') {
    if (mode === 'init') {
        git('init', '-q', '--bare', '-b', 'main', repo);
        git('init', '-q', '-b', 'main', 'seed');
        git('-C', 'seed', 'config', 'user.email', 'fixture@example.invalid');
        git('-C', 'seed', 'config', 'user.name', 'Pilot fixture');
        // A POST grant by itself cannot enforce branch-level restrictions.
        writeFileSync(
            repo + '/hooks/pre-receive',
            [
                '#!/bin/sh',
                'read -r old new ref || exit 1',
                'test "$ref" = refs/heads/ahp-pilot || exit 1',
                'test "$old" = 0000000000000000000000000000000000000000 || exit 1',
                'if read -r extra; then exit 1; fi',
                ''
            ].join('\n'),
            { mode: 0o700 }
        );
        writeFileSync('events', '');
    }
    appendFileSync('seed/example.txt', mode + '\n');
    git('-C', 'seed', 'add', 'example.txt');
    git('-C', 'seed', 'commit', '-qm', mode);
    git('-C', repo, 'fetch', '-q', '../seed', 'refs/heads/main:refs/heads/main');
}
if (mode === 'verify' || mode === 'advance' || mode === 'init') {
    const events = readFileSync('events', 'utf8').trim().split('\n');
    const counts = (name: string) => events.filter((line) => line === name).length;
    console.log(
        JSON.stringify({
            commit: git('-C', repo, 'rev-parse', 'refs/heads/main'),
            pushed: git('-C', repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads/ahp-pilot') || null,
            requests: { refs: counts('refs'), upload: counts('upload'), receive: counts('receive') }
        })
    );
} else {
    assert(mode === 'serve' || mode === 'serve-hook');
    assert(/^[a-f0-9-]{36}$/.test(principal));
    const hook =
        mode === 'serve-hook'
            ? (await import('./hook-server.mjs')).createVerifier(verifier, principal)
            : undefined;
    if (!hook) assert(/^[a-f0-9]{64}$/.test(verifier));
    const expected = hook ? undefined : Buffer.from(verifier, 'hex');
    const max = 2 * 1024 * 1024;
    const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, async (req, res) => {
        const reject = (code: number) => res.writeHead(code, { 'Cache-Control': 'no-store' }).end('pilot-denied');
        if (!req.url) return reject(400);
        if (hook?.oauth && req.url.startsWith('/oauth/')) return hook.oauth(req, res);
        const token = req.headers['x-pilot-git'];
        if (Array.isArray(token)) return reject(403);
        const grant = hook?.authorize(token);
        if (hook ? !grant : !token || !expected || !timingSafeEqual(createHash('sha256').update(token).digest(), expected)) {
            return reject(403);
        }
        const discovery =
            req.method === 'GET' &&
            ['git-upload-pack', 'git-receive-pack'].some(
                (service) => req.url === root + '/info/refs?service=' + service
            );
        const service = ['git-upload-pack', 'git-receive-pack'].find(
            (name) =>
                req.method === 'POST' &&
                req.url === root + '/' + name &&
                req.headers['content-type'] === 'application/x-' + name + '-request'
        );
        if (!discovery && !service) return reject(404);
        try {
            const input = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > max || discovery) return reject(413);
                input.push(chunk);
            }
            const cgi: NodeJS.ProcessEnv = {
                ...env,
                GIT_PROJECT_ROOT: process.cwd(),
                GIT_HTTP_EXPORT_ALL: '1',
                PATH_INFO: '/' + repo + '/' + (discovery ? 'info/refs' : service),
                QUERY_STRING: discovery ? req.url.split('?')[1] : '',
                REMOTE_USER: principal,
                REMOTE_ADDR: '127.0.0.1',
                REQUEST_METHOD: req.method,
                CONTENT_LENGTH: String(size),
                CONTENT_TYPE: req.headers['content-type'] || ''
            };
            if (req.headers['git-protocol'] === 'version=2') cgi.HTTP_GIT_PROTOCOL = 'version=2';
            if (req.headers['content-encoding'] === 'gzip') cgi.HTTP_CONTENT_ENCODING = 'gzip';
            // A new environment keeps the synthetic credential out of Git and receive hooks.
            const result = spawnSync('git', ['http-backend'], {
                env: cgi,
                input: Buffer.concat(input),
                timeout: 10000,
                maxBuffer: max
            });
            if (result.status !== 0) return reject(502);
            const idx = result.stdout.indexOf('\r\n\r\n');
            if (idx < 0) return reject(502);
            const headers = result.stdout.subarray(0, idx).toString('ascii');
            const type = headers.match(
                /^Content-Type: (application\/x-git-(?:upload|receive)-pack-(?:advertisement|result))\r?$/im
            );
            if (!type || /^Status:/im.test(headers)) return reject(502);
            const operation = discovery ? 'refs' : service === 'git-upload-pack' ? 'upload' : 'receive';
            appendFileSync('events', operation + '\n');
            if (hook && grant) hook.record(grant, operation);
            res.writeHead(200, { 'Content-Type': type[1], 'Cache-Control': 'no-store' });
            res.end(result.stdout.subarray(idx + 4));
        } catch {
            reject(500);
        }
    });
    server.listen(Number(port), host);
}
