// Deliberately opt-in. The installed VS Code CLI can download a matching server.
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createInterface } = require('node:readline');
const { WebSocket } = require('ws');
const assert = require('node:assert/strict');
const { test } = require('node:test') as typeof import('node:test');

test('standalone Agent Host negotiates AHP through the CLI', {timeout: 180000}, async t => {
    const code = process.env.REMOTE_AHP_AGENT_HOST;
    if (!code) throw Error('Set REMOTE_AHP_AGENT_HOST to the VS Code CLI executable.');
    const dir = mkdtempSync(join(tmpdir(), 'ahp-test-'));
    const children = [];
    const signal = AbortSignal.timeout(150000);
    let client;
    function start(command: string, args: string[]) {
        const proc = spawn(command, args, {cwd: dir, env: {...process.env, AZURE_TOKEN_CREDENTIALS: 'invalid-for-direct-test'}});
        children.push(proc);
        return proc;
    }
    t.after(async () => {
        client?.terminate();
        await Promise.all(children.map(async child => {
            if (child.exitCode !== null || child.signalCode || !child.pid) return;
            const done = once(child, 'exit', {signal: AbortSignal.timeout(5000)});
            child.kill();
            await done.catch(() => child.kill('SIGKILL'));
        }));
        rmSync(dir, {recursive: true, force: true});
    });
    const token = randomBytes(32).toString('hex');
    const key = join(dir, 'host.key');
    writeFileSync(key, token, {mode: 0o600});
    const host = start(resolve(code), ['agent', 'host', '--foreground', '--new-instance',
        '--host', '127.0.0.1', '--port', '0', '--connection-token-file', key,
        '--user-data-dir', join(dir, 'user'), '--server-data-dir', join(dir, 'server'), '--idle-timeout', '120']);
    const port = await new Promise((resolve, reject) => {
        host.once('error', reject);
        host.once('exit', () => reject(Error('Agent Host exited before readiness.')));
        signal.addEventListener('abort', () => reject(Error('Agent Host timed out.')));
        // Host output can contain the authorization secret. Only capture the port.
        for (const input of [host.stdout,host.stderr]) createInterface({input}).on('line', line => {
            const match = /ws:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(line);
            if (match) resolve(match[1]);
        });
    });
    const cli = process.env.REMOTE_AHP_CLI || require.resolve('../dist/cli');
    const bridge = start(process.execPath, [resolve(cli), 'connect', 'ws://127.0.0.1:' + port, '--auth','token','--stdio']);
    bridge.stdin.end(token);
    const [line] = await once(createInterface({input:bridge.stdout}), 'line', {signal});
    assert.ok(!line.includes(token));
    client = new WebSocket(JSON.parse(line).url);
    await once(client, 'open', {signal});
    let id = 0;
    async function request(method: string, params = {}) {
        client.send(JSON.stringify({jsonrpc:'2.0', method, id:++id, params:{channel:'ahp-root://',...params}}));
        while (true) {
            const [raw] = await once(client,'message',{signal});
            const reply = JSON.parse(raw);
            if (reply.method || reply.id !== id) continue;
            assert.ok(!reply.error && 'result' in reply, 'Agent Host rejected ' + method);
            return reply.result;
        }
    }
    const hello = await request('initialize', {clientId: randomUUID(), protocolVersions:['1.2.0','1.1.0','1.0.0']});
    assert.ok(['1.2.0','1.1.0','1.0.0'].includes(hello.protocolVersion));
    await request('ping');
    const reply = await request('subscribe');
    const {agents} = reply.snapshot?.state ?? reply.state ?? reply;
    assert.ok(Array.isArray(agents));
    console.log('PASS AHP', hello.protocolVersion, 'ping and root subscription, agents', agents.length);
});
