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

const openShell = { tenant, clientId, apiId: 'cccccccc-3333-4333-8333-333333333333', host: 'ahp.corp.example' };

test('OpenShell ignores ACA and rejects workspace or malformed routing before sign-in', async t => {
    const {run, editor, config, workspaceConfig, messages} = adapter(t);
    let requests = 0;
    editor.authentication.getSession = () => { requests++; throw Error(); };
    for (const v of [undefined, {...openShell, host:'http://wrong'}, {...openShell, clientId:openShell.apiId},
        {...openShell, tenant:'00000000-0000-0000-0000-000000000000'},
        {...openShell, host:'127.0.0.1'}, {...openShell, host:'127.0.0.1:18443'}, {...openShell, key:'sensitive'}]) {
        config.openShell = v;
        await run('connectOpenShell');
    }
    config.openShell = openShell;
    workspaceConfig.openShell = {...openShell,host:'other.example'};
    await run('connectOpenShell');
    assert.equal(requests, 0);
    assert.doesNotMatch(messages.join(' '), /sensitive|other.example/);
});

for (const insiders of [false,true]) test('OpenShell uses a single editor sign-in and refreshes each upgrade ' + insiders,
    { timeout: 10000 }, async t => {
    const { WebSocket, WebSocketServer } = require('../../../packages/remote-ahp/node_modules/ws');
    const { once } = require('node:events');
    const { readFileSync } = require('node:fs');
    const {run, editor, config, messages, state, secrets} = adapter(t,insiders);
    config.openShell = openShell;
    config.executable = '/ignored';
    state.set('remote-ahp.microsoftConfig',{ provider:'azureCli' });
    const server = new WebSocketServer({host:'127.0.0.1',port:0});
    await once(server,'listening');
    server.on('connection', ws => ws.on('message', message => ws.send(message.toString())));
    t.after(() => { for(const s of server.clients) s.terminate(); server.close(); });
    let registered, profile, change, interactive = 0, silent = 0, current = 'alice';
    editor.chat.registerRemoteAgentHost = host => {
        registered = host;
        return {dispose:()=>registered = undefined};
    };
    t.mock.method(require('node:child_process'),'spawn', (exe,args) => {
        assert.equal(args[0],'--agents');
        profile = args[2];
        const directory = profile;
        t.after(()=>rmSync(directory,{recursive:true,force:true}));
        const proc = Object.assign(new EventEmitter(), {unref(){}});
        queueMicrotask(()=>proc.emit('spawn'));
        return proc;
    });
    editor.authentication.getSession = (provider, scopes, options) => {
        assert.equal(provider,'microsoft');
        assert.deepEqual(scopes,['api://' + openShell.apiId + '/Sandbox.Use','VSCODE_TENANT:' + tenant,'VSCODE_CLIENT_ID:' + clientId]);
        if (options.createIfNone) interactive++;
        else {
            assert.equal(options.silent,true);
            assert.equal(options.account.id,'alice');
            silent++;
        }
        return {account:{id:current}, accessToken:'synthetic-entra-' + silent};
    };
    editor.authentication.onDidChangeSessions = fn => {change=fn; return {dispose:()=>change=undefined};};
    const attempts = [];
    t.mock.method(require('node:https'),'request', options => {
        attempts.push([options.host,options.path,options.headers.Authorization]);
        return require('node:http').request({...options,protocol:'http:',host:'127.0.0.1',port:server.address().port,
            agent:false,createConnection:undefined});
    });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url,init) => {
        requests.push([url,init.method,init.headers.Authorization]);
        return new Response(null,{status:204});
    });
    await run(insiders ? 'sandboxes' : 'connect');
    assert.deepEqual(requests,[['https://' + openShell.host + '/v1/me/sandbox','GET','Bearer synthetic-entra-1']]);
    const local = insiders ? registered : JSON.parse(readFileSync(join(profile,'User/settings.json')))['chat.remoteAgentHosts'][0];
    assert.ok(local);
    for (let i=0;i<2;i++) {
        const client = new WebSocket(local.address + '/?tkn=' + local.connectionToken);
        await once(client,'open');
        const frame = JSON.stringify({jsonrpc:'2.0',method:'test',id:i}); client.send(frame);
        assert.equal(String((await once(client,'message'))[0]),frame);
        client.close();
        await once(client,'close');
    }
    assert.equal(interactive,1);
    assert.deepEqual(attempts,[2,3,4].map(n=>[openShell.host,'/ahp','Bearer synthetic-entra-' + n]));
    assert.equal(secrets.size,0);
    assert.equal(state.size,1);
    assert.doesNotMatch(JSON.stringify([local,messages]),/synthetic-entra|ahp.corp.example/);
    current = 'bob';
    change({provider:{id:'microsoft'}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(change,undefined);
    assert.equal(registered,undefined);
    await run('disconnect');
});

test('disconnect during OpenShell sign-in cancels before any socket or session listener', async t => {
    const {run,editor,config,messages} = adapter(t);
    config.openShell = openShell;
    let finish, calls = 0;
    editor.authentication.getSession = () => {calls++;return new Promise(resolve=>finish=resolve);};
    const pending = run('connectOpenShell');
    await run('disconnect');
    finish({account:{id:'alice'},accessToken:'sensitive'});
    await pending;
    assert.equal(calls,1);
    assert.doesNotMatch(messages.join(' '), /sensitive/);
});

test('OpenShell is first in a fresh profile, no gateway offers setup guidance and never tries ACA', async t => {
    const {run,editor,config,messages} = adapter(t);
    const menus = [];
    editor.window.showQuickPick = items => { menus.push(items.map(item => item.label)); return items[0]; };
    await run('connect');
    await run('sandboxes');
    assert.deepEqual(menus.map(items => items[0]), Array(2).fill('Connect to OpenShell Sandbox'));
    assert.equal(messages.filter(s => s.includes('remoteAhp.openShell in User Settings')).length,2);
    config.openShell = { host:'unconfigured' };
    await run('sandboxes');
    assert.ok(!menus.at(-1).some(label => label.includes('Direct')));
    config['sandboxes.mode'] = 'direct';
    editor.window.showQuickPick = items => { menus.push(items.map(item => item.label)); };
    await run('sandboxes');
    assert.equal(menus.at(-1)[0], 'Create Sandbox...');
});

for (const insiders of [false,true]) test('OpenShell requests consent before a single reservation, rejects redirection and never switches accounts ' + insiders, async t => {
    const {run,editor,context,config,messages,state,secrets} = adapter(t,insiders);
    context.extension = { packageJSON: {remoteAhpEnterprise:openShell} };
    editor.chat.registerRemoteAgentHost = () => assert.fail();
    let sessions = 0, changed = false, approvals = 0, decision;
    editor.authentication.getSession = () => {
        sessions++;
        return { account:{id:changed?'bob':'alice'}, accessToken:'synthetic-only' };
    };
    editor.authentication.onDidChangeSessions = () => ({dispose(){}});
    const methods = [];
    t.mock.method(globalThis,'fetch', async (url,init) => {
        assert.equal(url,'https://' + openShell.host + '/v1/me/sandbox');
        methods.push(init.method);
        return new Response(null,{status:init.method==='POST'?429:409});
    });
    editor.window.showWarningMessage = (text,options,action) => {
        assert.ok(options.modal);
        assert.match(text,/billable/);
        approvals++;
        if (decision==='changed account') changed=true;
        if (decision==='changed settings') config.openShell = {...openShell, host:'other.example'};
        return decision ? action : undefined;
    };
    config.openShell = {...openShell, host:'other.example'};
    await run('connectOpenShell');
    assert.equal(sessions,0);
    delete config.openShell;
    await run('connectOpenShell'); // Decline.
    assert.deepEqual(methods,['GET']);
    decision='changed account';
    await run('connectOpenShell');
    changed=false;
    decision='changed settings';
    await run('connectOpenShell');
    delete config.openShell;
    assert.deepEqual(methods,['GET','GET','GET']);
    decision='approve';
    await run('connectOpenShell');
    assert.equal(approvals,4);
    assert.deepEqual(methods,['GET','GET','GET','GET','POST']);
    assert.ok(messages.some(m => m.includes('No OpenShell capacity')));
    assert.equal(state.size + secrets.size,0);
    assert.doesNotMatch(messages.join(' '), /synthetic-only|other.example|ahp.corp.example/);
});
