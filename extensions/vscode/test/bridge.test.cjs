const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { once } = require('node:events');
const root = process.env.REMOTE_AHP_EXTENSION || resolve(__dirname, '..');
const { plan, profile, launch, executable } = require(resolve(root, 'out/bridge'));

test('only explicit absolute overrides replace the bundled bridge', () => {
    assert.equal(executable(root, process.execPath), process.execPath);
    assert.throws(() => executable(root, 'remote-ahp'));
    assert.throws(() => executable(resolve('missing-extension'), ''));
    assert.throws(() => launch('', [], '', () => {}));
});

test('direct and Azure hosts use private discovery and separate credentials', () => {
    const target = 'wss://host.example/ahp';
    assert.deepEqual(plan({ target, auth: 'bearer' }), {
        args: ['connect', target, '--stdio', '--auth', 'bearer'], needsSecret: true
    });
    const file = resolve('private file');
    assert.deepEqual(plan({target: 'trial', sessionsFile: file, credentialFile: file}).args,
        ['connect', 'trial', '--stdio', '--sessions-file', file]);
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
    const parse = url => profile(JSON.stringify({url}));
    const s = parse('ws://127.0.0.1:4321/?tkn=' + token);
    assert.equal(s['chat.remoteAgentHosts'][0].connectionToken, token);
    assert.equal(s['chat.tools.terminal.enableAutoApprove'], false);
    assert.throws(() => parse('ws://example.org:4321/?tkn=' + token));
    assert.throws(() => parse('ws://127.0.0.1:4321/?tkn=short'));
});

test('child startup failure rejects discovery', async () => {
    const bridge = launch(resolve('missing-executable'), [], '', () => {});
    await assert.rejects(bridge.ready);
});

test('native bridge discovery and stop', {skip: !process.env.REMOTE_AHP_EXTENSION && !process.env.REMOTE_AHP_EXE}, async () => {
    const {args} = plan({target: 'ws://127.0.0.1:8080'});
    const exe = executable(root, process.env.REMOTE_AHP_EXTENSION ? '' : process.env.REMOTE_AHP_EXE);
    const oldPath = process.env.PATH;
    process.env.PATH = '';
    let bridge;
    try { bridge = launch(exe, args, '', () => {}); }
    finally { process.env.PATH = oldPath; }
    const {child, ready} = bridge;
    const closed = once(child, 'close');
    try { assert.match((await ready)['chat.remoteAgentHosts'][0].address, /^ws:\/\/127\.0\.0\.1:/); }
    finally { child.kill(); await closed; }
});
