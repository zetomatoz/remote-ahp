const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const root = resolve(__dirname, '..');
const { microsoft, readCredential, secretKey } = require(resolve(root, process.env.REMOTE_AHP_SOURCE ? 'dist' : 'out', 'authentication'));
const target = { kind: 'aca', id: 'sandbox', host: 'host', ip: '10.0.0.1' };

test('Microsoft sign-in once, same-account silent renewal, stop on account switch', async () => {
    const actions = [];
    let account = { id: 'original' };
    let disposed = false;
    const authentication = {
        getSession(provider, scopes, options) {
            assert.equal(provider, 'microsoft');
            assert.deepEqual(scopes, ['https://auth.adcproxy.io/.default']);
            actions.push(options);
            return { account, accessToken: 'token' + actions.length };
        },
        onDidChangeSessions() { return { dispose() { disposed = true; } }; }
    };
    const control = new AbortController();
    const token = await microsoft({ authentication }, control.signal, () => control.abort());
    assert.equal(await token(control.signal), 'token2');
    assert.equal(await token(control.signal), 'token3');
    assert.deepEqual(actions[0], { createIfNone: true });
    assert.deepEqual(actions[1], { silent: true, account });
    account = { id: 'other' };
    await assert.rejects(token(control.signal));
    assert.equal(disposed, true);
});

test('SecretStorage is opt-in and bound to the resolved destination', async () => {
    const secrets = new Map();
    const storage = { get: key => secrets.get(key), store: (key, value) => secrets.set(key,value) };
    const value = 'a'.repeat(64);
    let prompts = 0;
    const editor = { window: {
        showInputBox({ password }) { assert.ok(password); prompts++; return value; },
        showQuickPick(options) { return options[prompts === 1 ? 0 : 1]; }
    }};
    assert.equal(await readCredential(editor, storage, target), value);
    assert.equal(secrets.size, 0);
    await readCredential(editor, storage, target);
    assert.equal(await readCredential(editor, storage, target), value);
    assert.equal(prompts, 2);
    for (const field of ['id','host','ip'])
        assert.equal(secrets.has(secretKey({...target, [field]: 'changed'})), false);
});

test('use tenant and application hints on both sign-in and reconnect, keeping the ACA audience fixed', async () => {
    const tenant = 'aaaaaaaa-1111-4111-8111-111111111111';
    const clientId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const scopesSeen = [];
    const authentication = {
        getSession(provider, scopes) {
            assert.equal(provider, 'microsoft');
            scopesSeen.push(scopes);
            return {account: {id:'test'}, accessToken: 'for-aca'};
        },
        onDidChangeSessions() { return { dispose() {} }; }
    };
    const signal = new AbortController().signal;
    const current = await microsoft({ authentication }, signal, () => {}, {tenant, clientId});
    await current(signal);
    const expected = ['https://auth.adcproxy.io/.default', 'VSCODE_TENANT:' + tenant, 'VSCODE_CLIENT_ID:' + clientId];
    assert.deepEqual(scopesSeen, [expected, expected]);
    await assert.rejects(microsoft({authentication}, signal, () => {}, {clientId}));
    await assert.rejects(microsoft({authentication}, signal, () => {}, {tenant:'malformed'}));
});

test('direct credential cancellation and explicit file take precedence over persistence',async t => {
    const fs = require('node:fs');
    const dir = fs.mkdtempSync(resolve(require('node:os').tmpdir(),'auth-'));
    t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
    const file = resolve(dir,'host.key');
    fs.writeFileSync(file,'use-from-file\r\n',{mode:0o600});
    const direct = {kind:'direct',auth:'token',url:'wss://example.org/'};
    assert.notEqual(secretKey(direct),secretKey({...direct,auth:'bearer'}));
    const editor = {window:{
        showInputBox() {return undefined;}, showQuickPick() {return undefined;}
    }};
    assert.equal(await readCredential(editor,{},direct,file),'use-from-file');
    const empty = {get:()=>undefined};
    await assert.rejects(readCredential(editor,empty,direct),/Cancelled/);
    editor.window.showInputBox = ()=>'one-time';
    await assert.rejects(readCredential(editor,empty,direct),/Cancelled/);
});
