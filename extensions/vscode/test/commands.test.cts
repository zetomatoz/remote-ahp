const {test} = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {mkdtempSync, rmSync, writeFileSync, chmodSync, symlinkSync, unlinkSync} = require('node:fs');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {adapter} = require('./editor.cts');
const tenant = 'aaaaaaaa-1111-4111-8111-111111111111';
const clientId = 'bbbbbbbb-2222-4222-8222-222222222222';

test('Microsoft sign-in check stores only verified IDs and redacts provider errors', async t => {
    const {run,editor,inputs,state,messages} = adapter(t);
    const requests = [];
    let disposed = 0;
    editor.authentication.getSession = (name,scopes,options) => {
        requests.push({name,scopes,options});
        return {account:{id:'original'},accessToken:'provider-sensitive'};
    };
    editor.authentication.onDidChangeSessions = () => ({dispose:()=>disposed++});
    await run('checkSignIn'); // Cancel the tenant picker.
    inputs.push(tenant);
    await run('checkSignIn'); // Cancel the application picker.
    assert.equal(requests.length,0);
    inputs.push(tenant,clientId);
    await run('checkSignIn');
    assert.equal(disposed,1);
    assert.deepEqual([...state.values()],[{tenant,clientId}]);
    assert.equal(requests[0].name,'microsoft');
    assert.deepEqual(requests[1].scopes,['https://auth.adcproxy.io/.default','VSCODE_TENANT:'+tenant,'VSCODE_CLIENT_ID:'+clientId]);
    assert.equal(requests[1].options.silent,true);
    editor.authentication.getSession = () => {throw Error('provider-sensitive AADSTS65002');};
    inputs.push('');
    await run('checkSignIn');
    assert.match(messages.at(-1),/AADSTS65002/);
    assert.doesNotMatch(messages.join(' '),/provider-sensitive/);
    assert.deepEqual([...state.values()],[{tenant,clientId}]);
    await run('resetSignIn');
    assert.equal(state.get('remote-ahp.microsoftConfig'),undefined);
});

test('workspace import reads a local key only after explicit consent and checks ownership', async t => {
    const {run,editor,inputs,messages,secrets,config} = adapter(t);
    const dir = mkdtempSync(join(tmpdir(),'import-'));
    t.after(() => rmSync(dir,{recursive:true,force:true}));
    const file = join(dir,'sessions.json'), key = join(dir,'host.key');
    const host = {host:'sample.eastus2.adcproxy.io', sandbox_id:tenant, network:'public'};
    const attempt = async (...values) => {
        inputs.push(...values);
        await run('importWorkspace');
    };
    await attempt();
    await attempt('relative/sessions.json');
    writeFileSync(file,JSON.stringify({sample:host,other:host}));
    await attempt(file);
    writeFileSync(file,JSON.stringify({sample:host}));
    await attempt(file);
    const consent = editor.window.showInformationMessage;
    editor.window.showInformationMessage = () => undefined;
    await attempt(file,'');
    assert.equal(messages.length,2);
    editor.window.showInformationMessage = consent;
    writeFileSync(key,'x'.repeat(1027),{mode:0o600});
    await attempt(file,'');
    assert.equal(secrets.size,0);
    writeFileSync(key,'x'.repeat(64));
    if (process.platform !== 'win32') {
        chmodSync(key,0o644);
        await attempt(file,'');
        assert.equal(secrets.size,0);
        unlinkSync(key);
        const original = join(dir,'original');
        writeFileSync(original,'x'.repeat(64),{mode:0o600});
        symlinkSync(original,key);
        await attempt(file,'');
        assert.equal(secrets.size,0);
        unlinkSync(key);
        writeFileSync(key,'x'.repeat(64),{mode:0o600});
    }
    await attempt(file,'sampleaccount');
    assert.equal(secrets.size,1);
    config.executable = process.execPath;
    await run('connect');
    assert.match(messages.join(' '),/Clear remoteAhp.executable/);
    writeFileSync(file, JSON.stringify({sample:{...host,sandbox_id:clientId}}));
    await attempt(file,'');
    assert.match(messages.at(-1),/Forget the previous assignment/);
    assert.equal(secrets.size,1);
    await run('forget');
    assert.equal(secrets.size,0);
});

test('manual destinations and explicit bridge overrides use only a private pipe',async t => {
    const {run,editor,config,inputs,choices,messages} = adapter(t);
    editor.env.appName = 'Visual Studio Code - Insiders';
    config.executable = process.execPath;
    await run('connect');
    inputs.push('invalid alias');
    await run('forget');
    assert.match(messages.at(-1),/Could not clear/);
    const key = 'only-for-stdin';
    let bytes = '', killed = false, profile;
    t.mock.method(require('node:child_process'),'spawn',(_exe,args) => {
        const proc = Object.assign(new EventEmitter(), {unref(){},kill(){killed=true;}});
        if (args[0] === '--agents') {
            if (process.platform === 'darwin') assert.equal(_exe, join(editor.env.appRoot, 'bin', 'code'));
            profile = args[2];
            queueMicrotask(()=>proc.emit('spawn'));
            return proc;
        }
        assert.ok(!args.includes(key));
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.stdin.on('data',chunk=>bytes+=chunk);
        queueMicrotask(()=>{
            proc.stderr.write('remote-ahp: connected\nremote-ahp: failed\n'+key);
            proc.stdout.end(JSON.stringify({url:'ws://127.0.0.1:4567/?tkn='+'a'.repeat(64)})+'\n');
        });
        return proc;
    });
    choices.push(0,1);
    inputs.push('wss://example.org/agent',key);
    await run('connect');
    assert.ok(profile);
    t.after(()=>rmSync(profile,{recursive:true,force:true}));
    assert.equal(bytes,key);
    await run('connect');
    assert.match(messages.at(-1),/Disconnect/);
    await run('disconnect');
    assert.ok(killed);
    assert.ok(!messages.join(' ').includes(key));
});
