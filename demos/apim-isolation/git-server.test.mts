import { execFileSync, spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureSource } from './fixture-source.mts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:net';

test('fixture requires a credential, serves Git and only accepts one new scratch branch', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ahp-git-'));
    const fixture = join(cwd, 'git-server.mjs');
    writeFileSync(fixture, fixtureSource('git-server.mjs'));
    const token = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(token).digest('hex');
    const server = (mode: string) =>
        JSON.parse(execFileSync(process.execPath, [fixture, mode], { cwd, encoding: 'utf8' }));
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const info = socket.address();
    assert(info && typeof info !== 'string');
    socket.close();
    const orig = server('init');
    const child = spawn(process.execPath, [fixture, 'serve', hash, randomUUID(), String(info.port), '127.0.0.1'], {
        cwd,
        stdio: 'ignore'
    });
    const url = 'http://127.0.0.1:' + info.port + '/synthetic/team/_git/pilot';
    try {
        for (let i = 0; i < 50; i++) {
            const response = await fetch(url + '/info/refs?service=git-upload-pack').catch(() => undefined);
            if (response) {
                assert.equal(response.status, 403);
                break;
            }
            await wait(40);
        }
        assert.equal(
            (await fetch(url + '/info/refs?service=git-upload-pack', { headers: { 'x-pilot-git': 'wrong' } }))
                .status,
            403
        );
        const git = (...args: string[]) =>
            execFileSync('git', args, {
                cwd,
                env: {
                    PATH: process.env.PATH,
                    GIT_TERMINAL_PROMPT: '0',
                    GIT_CONFIG_NOSYSTEM: '1',
                    GIT_CONFIG_GLOBAL: '/dev/null',
                    GIT_CONFIG_COUNT: '1',
                    GIT_CONFIG_KEY_0: 'http.extraHeader',
                    GIT_CONFIG_VALUE_0: 'x-pilot-git: ' + token
                },
                stdio: ['ignore', 'pipe', 'pipe'],
                encoding: 'utf8'
            }).trim();
        git('clone', url, 'client');
        assert.equal(git('-C', 'client', 'rev-parse', 'HEAD'), orig.commit);
        const updated = server('advance');
        git('-C', 'client', 'pull', '--ff-only');
        assert.equal(git('-C', 'client', 'rev-parse', 'HEAD'), updated.commit);
        git(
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
        assert.throws(() => git('-C', 'client', 'push', 'origin', 'HEAD:main'));
        git('-C', 'client', 'push', 'origin', 'HEAD:refs/heads/ahp-pilot');
        const status = server('verify');
        assert.equal(status.pushed, git('-C', 'client', 'rev-parse', 'HEAD'));
        assert.equal(status.commit, updated.commit);
        assert(status.requests.upload >= 2 && status.requests.receive >= 1);
    } finally {
        child.kill();
        rmSync(cwd, { recursive: true, force: true });
    }
});
