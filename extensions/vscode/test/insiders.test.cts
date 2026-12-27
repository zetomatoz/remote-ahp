const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { connect } = require('node:net');
const { adapter } = require('./editor.cts');

function insiders(t: import('node:test').TestContext) {
    const api = adapter(t, true);
    api.config.hosts = [{ target: 'ws://127.0.0.1:7000' }];
    const forbidden = () => { throw Error('Unexpected profile or process'); };
    const spawn = t.mock.method(require('node:child_process'), 'spawn', forbidden);
    const write = t.mock.method(fs, 'writeFileSync', forbidden);
    const mkdir = t.mock.method(fs, 'mkdtempSync', forbidden);
    t.after(() => {
        for (const fn of [spawn, write, mkdir]) assert.equal(fn.mock.callCount(), 0);
    });
    return api;
}

test('Insiders checks the window, policy and proposal before prompting', async t => {
    const { run, editor, config, messages } = insiders(t);
    const pick = t.mock.method(editor.window, 'showQuickPick');
    editor.workspace.isAgentManaged = false;
    await run('connect');
    assert.match(messages.at(-1), /Agents window/);
    editor.workspace.isAgentManaged = true;
    config.remoteAgentHostsEnabled = false;
    await run('connect');
    assert.match(messages.at(-1), /disabled/);
    config.remoteAgentHostsEnabled = true;
    for (const key of ['tools.terminal.enableAutoApprove', 'tools.global.autoApprove']) {
        config[key] = true;
        await run('connect');
        assert.match(messages.at(-1), /manual tool approval/);
        config[key] = false;
    }
    await run('connect');
    assert.match(messages.at(-1), /--enable-proposed-api=zetomatoz.remote-ahp-insiders/);
    Object.defineProperty(editor.chat, 'registerRemoteAgentHost', { get() { throw Error('private'); } });
    await run('connect');
    assert.doesNotMatch(messages.join(' '), /private/);
    assert.equal(pick.mock.callCount(), 0);
});

test('rejected registration closes the listener and never logs its address or token', async t => {
    const { run, editor, messages, subscriptions, state, secrets } = insiders(t);
    let first;
    editor.chat.registerRemoteAgentHost = entry => {
        first = entry;
        throw Error('Denied ' + entry.address + entry.connectionToken);
    };
    await run('connect');
    assert.ok(first);
    assert.match(messages.join(' '), /--enable-proposed-api/);
    const socket = connect(Number(new URL(first.address).port), '127.0.0.1');
    t.after(() => socket.destroy());
    await assert.rejects(once(socket, 'connect'), { code: 'ECONNREFUSED' });
    // A future proposal could change the return type. Do not leave an unmanaged listener.
    editor.chat.registerRemoteAgentHost = () => undefined;
    await run('connect');
    assert.equal(messages.filter(line => line.includes('--enable-proposed-api')).length, 2);
    let next, disposed = 0;
    editor.chat.registerRemoteAgentHost = entry => {
        next = entry;
        return { dispose() { disposed++; throw Error('private'); } };
    };
    await run('connect');
    assert.ok(next && next.connectionToken !== first.connectionToken);
    for (const item of subscriptions) item?.dispose?.();
    await run('disconnect');
    assert.equal(disposed, 1);
    assert.equal(state.size + secrets.size, 0);
    assert.doesNotMatch(messages.join(' '), /private|127\.0\.0\.1|[a-f0-9]{64}/);
});

test('disconnect while waiting for Microsoft cannot register a host later', { timeout: 5000 }, async t => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'insiders-sign-in-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sessionsFile = join(dir, 'sessions.json');
    fs.writeFileSync(sessionsFile, JSON.stringify({ demo: { network: 'public', host: 'sample.eastus2.adcproxy.io',
        sandbox_id: 'cccccccc-cccc-cccc-cccc-cccccccccccc' } }));
    const { run, config, editor } = insiders(t);
    config.hosts = [{ target: 'demo', sessionsFile }];
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers<void>();
    editor.authentication.getSession = () => { started.resolve(); return pending.promise; };
    editor.chat.registerRemoteAgentHost = t.mock.fn();
    const attempt = run('connect');
    await started.promise;
    await run('disconnect');
    await attempt;
    pending.resolve({ account: { id: 'test' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(editor.chat.registerRemoteAgentHost.mock.callCount(), 0);
});
