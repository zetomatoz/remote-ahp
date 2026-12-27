const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { once } = require('node:events');
const root = resolve(__dirname, '..');
const { plan, launch, executable } = require(resolve(root, process.env.REMOTE_AHP_SOURCE ? 'dist' : 'out', 'bridge'));
const { localEndpoint, settings } = require('@remote-ahp/core');

test('only explicit absolute executable overrides are accepted', () => {
    assert.equal(executable(process.execPath), process.execPath);
    assert.throws(() => executable('remote-ahp'));
    assert.throws(() => executable(''));
    assert.throws(() => launch('', [], '', () => {}));
});

test('direct and Azure hosts use private discovery and separate credentials', () => {
    const target = 'wss://host.example/ahp';
    assert.deepEqual(plan({ target, auth: 'bearer' }), {
        args: ['connect', target, '--stdio', '--auth', 'bearer'], needsSecret: true
    });
    const file = resolve('private file');
    assert.deepEqual(plan({target: 'demo', sessionsFile: file, credentialFile: file}).args,
        ['connect', 'demo', '--stdio', '--sessions-file', file]);
    assert.equal(plan({ target }).needsSecret, false);
    assert.equal(plan({ target: 'fix' }).needsSecret, true);
});

test('rejects mixed modes, unsafe targets and embedded credentials', () => {
    for (const target of ['ws://example.com','wss://user:pass@example.com','wss://example.com/?tkn=x','--help']) {
        assert.throws(() => plan({ target }));
    }
    assert.throws(() => plan({ target: 'wss://example.com', sessionsFile: resolve('sessions.json') }));
    assert.throws(() => plan({ target: 'wss://example.com', auth: 'unknown' }));
    assert.throws(() => plan({ target: 'wss://example.com', foundryAccount: 'example' }));
    assert.throws(() => plan({ target: 'alias', auth: 'none' }));
});

test('profile only accepts the local bridge URL and keeps approval manual', () => {
    const token = 'B'.repeat(64);
    const s = settings('ws://127.0.0.1:4321/?tkn=' + token);
    assert.equal(s['chat.remoteAgentHosts'][0].connectionToken, token);
    assert.equal(s['chat.tools.terminal.enableAutoApprove'], false);
    for (const url of [null, 'ws://example.org:4321/?tkn=' + token, 'ws://127.0.0.1:4321/?tkn=short',
        'ws://127.0.0.1:99999/?tkn=' + token, 'ws://127.0.0.1:80/?tkn=' + token]) {
        assert.throws(() => localEndpoint(url));
    }
});

test('child startup failure rejects discovery', async () => {
    const bridge = launch(resolve('missing-executable'), [], '', () => {});
    await assert.rejects(bridge.ready);
});

test('explicit Node CLI override discovers the endpoint and stops', {timeout: 15000}, async () => {
    const {args} = plan({target: 'ws://127.0.0.1:8080'});
    const cli = require.resolve('../../../packages/remote-ahp/dist/cli');
    const {child, ready} = launch(executable(process.execPath), [cli, ...args], '', () => {});
    const closed = once(child, 'close');
    try { assert.match(localEndpoint(await ready).address, /^ws:\/\/127\.0\.0\.1:/); }
    finally { child.kill(); await closed; }
});
