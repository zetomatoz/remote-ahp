const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Writable, Readable } = require('node:stream');
const { once, EventEmitter } = require('node:events');
const { join, delimiter, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { WebSocket, WebSocketServer } = require('../../../packages/remote-ahp/node_modules/ws');
const { adapter } = require('./editor.cjs');

const tenant = 'aaaaaaaa-1111-4111-8111-111111111111', principal = 'bbbbbbbb-2222-4222-8222-222222222222';
const subscription = 'cccccccc-3333-4333-8333-333333333333', id = 'dddddddd-4444-4444-8444-444444444444';
const base = '/subscriptions/' + subscription + '/resourceGroups/group/providers/';
const group = base + 'Microsoft.App/sandboxGroups/approved';
const identity = base + 'Microsoft.ManagedIdentity/userAssignedIdentities/inference';
const management = 'https://management.azuredevcompute.io/.default', ingress = 'https://auth.adcproxy.io/.default';
const arm = 'https://management.azure.com/.default', graph = 'https://graph.microsoft.com/User.Read';
const account = { id:'home.account', label:'Developer' };

// Exercise the real cross-platform executable resolver, then intercept the
// process boundary so no test can use a developer's actual Azure CLI login.
function mockCli(t) {
    const folder = mkdtempSync(join(tmpdir(), 'mock-az-'));
    const file = process.platform==='win32' ? 'az.exe' : 'az';
    writeFileSync(join(folder,file),'',{mode:0o700});
    const path = process.env.PATH;
    process.env.PATH = folder + delimiter + path;
    const cli = {
        account: {environmentName:'AzureCloud', state:'Enabled', tenantId:tenant, id:subscription,
            user:{type:'user',name:'Dev@example.org'}},
        scopes:[], calls:[], overrides:{}
    };
    const scopes = new Map([['https://auth.adcproxy.io',ingress],['https://graph.microsoft.com/',graph],
        ['https://management.azure.com/',arm],['https://management.azuredevcompute.io',management]]);
    const mock = t.mock.method(require('node:child_process'),'execFile',(exe,args,options,done) => {
        assert.equal(basename(exe),file);
        assert.equal(options.shell,false);
        assert.notEqual(options.cwd,process.cwd());
        assert.ok(options.timeout>0 && options.maxBuffer>0 && options.signal);
        cli.calls.push(args);
        const suffix = ['--only-show-errors','--output','json'];
        if (cli.intercept?.(args,options,done)) return;
        if (args[1]==='show') {
            assert.deepEqual(args,['account','show',...suffix]);
            return done(null,JSON.stringify(cli.account),'');
        }
        assert.deepEqual(args,['account','get-access-token','--subscription',subscription,'--resource',args[5],...suffix]);
        const scope = scopes.get(args[5]);
        assert.ok(scope);
        cli.scopes.push(scope);
        cli.onIssue?.(scope);
        done(null,JSON.stringify({tokenType:'Bearer',tenant,subscription,expires_on:Math.floor(Date.now()/1000)+3600,
            accessToken:'synthetic-'+scope,...cli.overrides}),'');
    });
    syncBuiltinESMExports();
    t.after(()=>{
        process.env.PATH=path;
        mock.mock.restore();
        syncBuiltinESMExports();
        rmSync(folder,{recursive:true,force:true});
        assert.ok(!JSON.stringify(cli.calls).includes('synthetic-'));
    });
    return cli;
}

function setup(t, insiders = false) {
    const ui = adapter(t, insiders);
    const { editor, messages, state } = ui;
    const session = { account, progress:[], approvals:[], requests:[], uploads:[], deleted:0, created:0 };
    const info = { id:group, location:'eastus2', properties:{provisioningState:'Succeeded'} };
    const records = () => [...state.entries()].filter(([key]) => key.startsWith('remote-ahp.sandbox.')).map(([,v])=>v);
    const record = () => records()[0];
    editor.ProgressLocation = {Notification:15};
    editor.chat.registerRemoteAgentHost = entry => {
        session.registration = entry;
        return { dispose() { delete session.registration; } };
    };
    editor.window.withProgress = (_, run) => run({ report: ({message}) => session.progress.push(message) },{
        onCancellationRequested(fn) { session.cancel = fn; return { dispose() {} }; }
    });
    editor.window.showWarningMessage = (message, options, action) => {
        assert.ok(options.modal);
        session.approvals.push({message, detail:options.detail, action});
        return session.decline ? undefined : action;
    };
    editor.window.showInformationMessage = (message, options, action) => {
        messages.push(message);
        if (action === 'Connect') assert.ok(options.modal);
        if (session.connect) return action;
    };
    editor.authentication.onDidChangeSessions = () => ({dispose() {}});
    editor.authentication.getSession = (provider, scopes, options) => {
        assert.equal(provider, 'microsoft');
        const [scope, hint] = scopes;
        assert.equal(hint,'VSCODE_TENANT:' + tenant);
        if (scope !== ingress || options.silent) assert.equal(options.account.id,account.id);
        session.requests.push(scope);
        if (options.silent && scope === management && session.lost) return;
        return { account:scope === session.switchAt ? { id:'different' } : session.account, accessToken:'synthetic-'+scope };
    };
    t.mock.method(globalThis,'fetch',async (url,options) => {
        assert.equal(options.redirect,'error');
        const user = url === 'https://graph.microsoft.com/v1.0/me?$select=id';
        if (!user) assert.equal(url,'https://management.azure.com'+group+'?api-version=2026-07-01');
        assert.ok(options.headers.Authorization==='Bearer synthetic-'+(user?graph:arm));
        return {ok:!session.deny, json:async()=>user ? { id:principal } : info};
    });

    // Exercise the packaged provider and real SDK pipeline. Replace only
    // Microsoft's HTTP endpoints, the VS Code API and long provisioning waits.
    const timers = require('node:timers/promises'), sleep = timers.setTimeout;
    const mock = t.mock.method(timers,'setTimeout',(ms,...args) =>
        [2000,4000,5000].includes(ms) ? Promise.resolve() : sleep(ms,...args));
    syncBuiltinESMExports();
    t.after(()=>{mock.mock.restore(); syncBuiltinESMExports();});
    let sandbox, ports=[];
    function reply(options, data) {
        assert.equal(options.hostname,'management.eastus2.azuredevcompute.io');
        const auth = Object.entries(options.headers).find(([k])=>k.toLowerCase()==='authorization');
        assert.ok(auth?.[1]==='Bearer synthetic-'+management);
        const url = new URL(options.path, 'https://example.org');
        const path = url.pathname.split('/sandboxes').at(-1);
        if (!path && options.method === 'GET') {
            if (session.badOwner && sandbox) return { value:[{ ...sandbox, id:principal }] };
            return { value:sandbox?[sandbox]:[] };
        }
        if (!path && options.method === 'POST') {
            const request = JSON.parse(data);
            assert.equal(request.labels['remote-ahp'],record().recovery.owner.label);
            assert.equal(record().recovery.owner.sandboxId, undefined);
            assert.deepEqual(request.ports,[]);
            session.created++;
            return sandbox = {id,...request,state:'Running'};
        }
        assert.equal(record().recovery.owner.sandboxId,id);
        if (options.method === 'DELETE') {
            assert.equal(path,'/'+id);
            if (session.blockDelete) throw Error('private diagnostic');
            session.deleted++;
            sandbox = undefined;
            ports=[];
            return;
        }
        if (path.endsWith('/files')) {
            const name = url.searchParams.get('path').split('/').at(-1);
            session.uploads.push(name);
            if (name==='host.key') session.key = data.toString();
            else assert.ok(data.length > 150);
            return {success:true,bytesWritten:data.length};
        }
        if (path.endsWith('/ports')) return {ports};
        const body = JSON.parse(data);
        if (path.endsWith('/executeShellCommand')) {
            const c = body.command;
            const stdout = c.includes('resolve.sh') ? '10.1.1.8' :
                c.includes('cat status') ? '0' : c.includes('start.sh') ? 'Agent Host ready' : '';
            return {exitCode:0,stdout,stderr:''};
        }
        if (path.endsWith('/egresspolicy')) {
            if (session.cancelSetup) session.cancel();
            session.policy = body;
            return body;
        }
        assert.ok(path.endsWith('/ports/add'));
        assert.deepEqual(body.auth.entraId.objectIds,[principal]);
        assert.deepEqual(body.auth.entraId.tenantIds,[tenant]);
        if (session.badPort) body.auth.anonymous=true;
        ports = [{...body,url:'https://unit.'+(info.properties.defaultDomain ?? 'eastus2.adcproxy.io')}];
        return {ports};
    }
    t.mock.method(require('node:https'),'request',(options,done)=>{
        if (options.host === 'unit.eastus2.adcproxy.io') {
            if (session.echoPort) {
                // Only in the offline test, redirect the verified destination to
                // a loopback echo server that checks the upgrade on the wire.
                return require('node:http').request({host:'127.0.0.1',port:session.echoPort,
                    headers:options.headers,path:options.path});
            }
            session.upgraded = options.headers.Authorization==='Bearer synthetic-'+ingress &&
                options.path==='/?tkn='+session.key;
            throw Error('offline upgrade');
        }
        const chunks=[];
        const req = new Writable({ write(chunk,_,cb) { chunks.push(chunk); cb(); } });
        req.once('finish',()=>{
            let data;
            try { data=reply(options,Buffer.concat(chunks)); }
            catch (error) { session.mockError = error; req.emit('error',error); return; }
            const result=Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
            result.headers={'content-type':'application/json'};
            result.statusCode = !data?204:options.path.includes('/files?')?201:options.method==='POST'&&options.path.match(/\/sandboxes\?/)?201:200;
            done(result);
        });
        return req;
    });
    async function manage(...indexes) {
        ui.choices.push(...indexes);
        await ui.run('sandboxes');
        if (session.mockError && !session.blockDelete) throw session.mockError;
    }
    async function create(...inputs) {
        ui.inputs.push('work',tenant,group,...inputs);
        await manage(0);
    }
    t.after(()=>{
        const printed = JSON.stringify([messages,[...state],session.approvals,session.progress]);
        assert.ok(!printed.includes('synthetic-') && !printed.includes('private diagnostic') && !printed.includes('unit.eastus2'));
        if (session.key) assert.ok(!printed.includes(session.key));
    });
    return {...ui, session, info, record, create, manage};
}

for (const insiders of [false,true]) test('packaged Sandboxes provisions and deletes via Microsoft '+(insiders?'Insiders':'Marketplace'),async t=>{
    const {session,create,record,secrets,manage,reload,run,messages}=setup(t,insiders);
    session.connect=insiders;
    await create();
    assert.deepEqual(session.requests.slice(0,4),[ingress,graph,arm,management]);
    assert.match(session.approvals[0].action,/public/);
    assert.ok(session.approvals[0].detail.includes(principal));
    assert.deepEqual(session.progress.slice(-4),['creation','host setup','ingress verification','credential storage']);
    assert.deepEqual(session.uploads,['setup.sh','stage-host.sh','start.sh','resolve.sh','host.key']);
    assert.equal(record().host.name,'work');
    assert.equal(record().host.assignment.sandbox_id,id);
    assert.ok(secrets.size===1 && secrets.get(record().savedKey)===session.key);
    assert.equal(session.policy.defaultAction,'Deny');
    if (insiders) {
        assert.ok(session.registration);
        await manage();
        assert.match(messages.at(-1),/Disconnect/);
        await run('disconnect');
        reload();
        session.requests=[];
        await run('connect');
        const {address,connectionToken} = session.registration;
        const socket = new WebSocket(address+'/?tkn='+connectionToken);
        await once(socket,'close');
        assert.ok(session.upgraded);
        assert.deepEqual(session.requests,[ingress,ingress]);
        assert.equal(session.created,1);
        await run('disconnect');
    }
    session.decline=true;
    await manage(1,1);
    assert.equal(session.deleted,0);
    session.decline=false;
    await manage(1,1);
    assert.equal(session.deleted,1);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
});

test('private group keeps the pinned route and optionally registers an existing Foundry deployment',async t=>{
    const {info,record,session,manage,inputs,run,secrets,state}=setup(t);
    Object.assign(info.properties,{publicNetworkAccess:'Disabled',environmentId:'private',defaultDomain:'team.eastus2.azurecontainerapps.io'});
    info.identity={userAssignedIdentities:{[identity]:{}}};
    state.set('remote-ahp.microsoftConfig',{tenant,clientId:principal});
    inputs.push('dev',group,'10.1.1.5','existing-connection','teamfoundry','10.1.1.8');
    await manage(0,1);
    assert.match(session.approvals[0].action,/private/);
    assert.equal(record().host.assignment.ip,'10.1.1.5');
    assert.equal(record().host.foundryAccount,'teamfoundry');
    assert.equal(session.policy.rules[0].match.host,'teamfoundry.services.ai.azure.com');
    await run('forget');
    assert.equal(secrets.size,0);
    assert.equal(record().host,undefined);
    assert.equal(session.deleted,0);
    await manage(1,0);
    assert.equal(record(),undefined);
    assert.equal(session.deleted,1);
});

test('rejects an ambiguous group, a different region, failed reads and a different Microsoft account',async t=>{
    const {create,session,info,record}=setup(t);
    session.switchAt=graph;
    await create();
    session.switchAt=undefined;
    session.deny=true;
    await create();
    session.deny=false;
    info.location='westus';
    await create();
    info.location='eastus2';
    info.properties.environmentId='linked';
    await create();
    assert.equal(session.created,0);
    assert.equal(record(),undefined);
    assert.equal(session.approvals.length,0);
});

test('cancelling the provider, group, optional settings or confirmation never creates a resource',async t=>{
    const {manage,create,info,inputs,session,record,config,messages}=setup(t);
    await manage(9);
    config.executable='/external';
    await manage(0);
    assert.match(messages.at(-1),/executable/);
    delete config.executable;
    await manage(0);
    inputs.push('dev');
    await manage(0);
    inputs.push('dev',tenant);
    await manage(0);
    info.identity={userAssignedIdentities:{[identity]:{}}};
    inputs.push('dev',tenant,group);
    await manage(0,0,4);
    inputs.push('dev',tenant,group);
    await manage(0,0,1);
    session.decline=true;
    await create();
    Object.assign(info.properties,{publicNetworkAccess:'Disabled',environmentId:'private',defaultDomain:'group.eastus2.azurecontainerapps.io'});
    await create();
    await create('10.1.1.5');
    inputs.push('dev',tenant,group,'10.1.1.5','connection','foundry');
    await manage(0,0,1);
    assert.equal(session.approvals.length,1);
    assert.equal(session.created,0);
    assert.equal(record(),undefined);
});

test('cancel during setup rolls back with an independent management request',async t=>{
    const {create,record,session,messages}=setup(t);
    session.cancelSetup=true;
    await create();
    assert.equal(record(),undefined);
    assert.equal(session.deleted,1);
    assert.match(messages.at(-1),/cancelled/);
});

test('never save the key or publish a host on a port policy failure',async t=>{
    const {create,record,session,secrets}=setup(t);
    session.badPort=true;
    await create();
    assert.equal(session.deleted,1);
    assert.equal(secrets.size,0);
    assert.equal(record(),undefined);
});

test('failed key storage and unconfirmed rollback leave a cleanup record across reload',async t=>{
    const {create,record,session,secrets,context,manage,reload,messages}=setup(t);
    session.blockDelete=true;
    const store=context.secrets.store;
    context.secrets.store=(k,v)=>{store(k,v); throw Error('private diagnostic');};
    await create();
    assert.equal(record().host,undefined);
    assert.equal(record().recovery.owner.sandboxId,id);
    assert.match(messages.at(-1),/retry cleanup/);
    reload();
    session.blockDelete=false;
    session.mockError=undefined;
    session.badOwner=true;
    await manage(1,0);
    assert.equal(session.deleted,0);
    assert.match(messages.at(-1),/Removal unconfirmed/);
    assert.ok(record());
    session.badOwner=false;
    await manage(1,0);
    assert.equal(session.deleted,1);
    assert.equal(secrets.size,0);
    assert.equal(record(),undefined);
});

test('checkpoints survive lost access, protect other secrets and prevent changed targets',async t=>{
    const {session,record,create,run,manage,messages,secrets,reload}=setup(t,true);
    session.lost=true;
    await create();
    assert.equal(session.created,0);
    session.lost=false;
    await create();
    const host=record().host;
    const key=secrets.get(host.savedKey);
    const real=host.assignment;
    host.assignment={...real,host:'changed.eastus2.adcproxy.io'};
    await run('connect');
    assert.ok(!session.registration);
    host.assignment=real;
    session.switchAt=ingress;
    await manage(1,0);
    assert.ok(!session.registration);
    session.switchAt=undefined;
    session.lost=true;
    await manage(1,1);
    assert.match(messages.at(-1),/Removal unconfirmed/);
    assert.ok(secrets.get(host.savedKey)===key);
    assert.ok(!record().host);
    session.lost=false;
    reload();
    await manage(1,0);
    assert.equal(session.deleted,1);
    secrets.set(host.savedKey,key);
    await create();
    assert.ok(secrets.get(host.savedKey)===key);
    assert.equal(record(),undefined);
    assert.equal(session.deleted,2);
});

test('a cancelled VS Code sign-in cannot finish later or start a concurrent create',async t=>{
    const {session,create,run,editor,record,messages}=setup(t);
    const pending=Promise.withResolvers(),started=Promise.withResolvers();
    editor.authentication.getSession=()=>{started.resolve();return pending.promise;};
    const task=create();
    await started.promise;
    await run('sandboxes');
    assert.match(messages.at(-1),/current operation/);
    session.cancel();
    pending.resolve({account,accessToken:'synthetic-test'});
    await task;
    assert.equal(session.created,0);
    assert.equal(record(),undefined);
});

const preference = 'remote-ahp.microsoftConfig';
const selected = {provider:'azureCli',tenant,subscriptionId:subscription,user:'dev@example.org'};

for (const insiders of [false,true]) test('Azure CLI creates, reconnects after reload and deletes in '+(insiders?'Insiders':'Marketplace'),async t=>{
    const cli=mockCli(t);
    const {session,record,inputs,run,manage,editor,state,secrets,reload} = setup(t,insiders);
    const echo = new WebSocketServer({host:'127.0.0.1',port:0});
    t.after(()=>{for (const client of echo.clients) client.terminate(); echo.close();});
    await once(echo,'listening');
    session.echoPort=echo.address().port;
    echo.on('connection',(client,request)=>{
        session.upgraded=request.headers.authorization==='Bearer synthetic-'+ingress && request.url==='/?tkn='+session.key;
        if (!session.upgraded) return client.terminate();
        client.on('message',data=>client.send(data.toString()));
    });
    if (!insiders) t.mock.method(require('node:child_process'),'spawn',(_,args)=>{
        assert.equal(args[0],'--agents');
        const dir=args[2];
        t.after(()=>rmSync(dir,{recursive:true,force:true}));
        session.registration=JSON.parse(readFileSync(join(dir,'User/settings.json')))['chat.remoteAgentHosts'][0];
        const proc=Object.assign(new EventEmitter(),{unref(){}});
        queueMicrotask(()=>proc.emit('spawn'));
        return proc;
    });
    await run('useAzureCli');
    assert.deepEqual(state.get(preference),selected);
    assert.deepEqual(cli.scopes,[ingress]);
    cli.scopes=[];
    inputs.push('dev',group);
    session.connect=true;
    await manage(0);
    assert.deepEqual(cli.scopes.slice(0,4),[ingress,graph,arm,management]);
    assert.match(session.approvals.at(-1).detail,/Azure CLI/);
    assert.deepEqual(record().host.identity,selected);
    assert.deepEqual(record().recovery.identity,selected);
    assert.ok(secrets.size===1 && secrets.get(record().savedKey)===session.key);
    editor.window.showInputBox=()=>assert.fail('Unexpected credential prompt');
    cli.scopes=[];
    let previous;
    for (let attempt=0;attempt<2;attempt++) {
        if (attempt) {
            await run('resetSignIn');
            reload();
            await run('connect');
        }
        assert.ok(session.registration);
        const {address,connectionToken}=session.registration;
        assert.ok(previous!==connectionToken);
        previous=connectionToken;
        for (let upgrade=0;upgrade<2;upgrade++) {
            session.upgraded=false;
            const socket=new WebSocket(address+'/?tkn='+connectionToken);
            await once(socket,'open');
            const reply=once(socket,'message',{signal:AbortSignal.timeout(5000)});
            const message=JSON.stringify({jsonrpc:'2.0',method:'ping',id:attempt*2+upgrade});
            socket.send(message);
            const [result]=await reply;
            assert.equal(result.toString(),message);
            assert.ok(session.upgraded);
            socket.close();
            await once(socket,'close');
        }
        await run('disconnect');
    }
    assert.deepEqual(cli.scopes,[ingress,ingress,ingress,ingress]);
    assert.equal(session.created,1);
    cli.scopes=[];
    await manage(1,1);
    assert.ok(cli.scopes.length && cli.scopes.every(s=>s===management));
    assert.equal(session.deleted,1);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
    assert.deepEqual(session.requests,[]);
});

test('inline CLI selection is scoped to the sandbox and respects subscription, cancellation and rollback',async t=>{
    const cli=mockCli(t);
    const {inputs,session,state,manage,record}=setup(t);
    inputs.push('dev');
    await manage(0,9);
    assert.equal(cli.calls.length,0);
    inputs.push('dev',group.replace(subscription,principal));
    await manage(0,1);
    assert.equal(session.created,0);
    assert.equal(cli.scopes.length,0);
    inputs.push('dev',group);
    session.cancelSetup=true;
    await manage(0,1);
    assert.equal(state.get(preference),undefined);
    assert.equal(session.deleted,1);
    assert.equal(record(),undefined);
    assert.deepEqual(session.requests,[]);
});

test('Azure CLI fails closed on invalid output, login failure, user changes and declined selection',async t=>{
    const cli=mockCli(t);
    const {session,state,run,inputs,messages}=setup(t);
    const original={tenant,clientId:principal};
    state.set(preference,original);
    session.decline=true;
    await run('useAzureCli');
    assert.equal(cli.scopes.length,0);
    session.decline=false;
    const valid=cli.account;
    for (const change of [{environmentName:'AzureUSGovernment'},{state:'Disabled'},{user:{type:'servicePrincipal'}},
        {user:{type:'user',name:' '}},{id:'wrong'},{tenantId:'wrong'}]) {
        cli.account={...valid,...change};
        await run('useAzureCli');
        assert.deepEqual(state.get(preference),original);
    }
    cli.account=valid;
    for (const invalid of [{tokenType:'Basic'},{tenant:id},{subscription:id},{accessToken:''},
        {accessToken:'bad value'},{expires_on:1},{expires_on:undefined}]) {
        cli.overrides=invalid;
        await run('useAzureCli');
        assert.deepEqual(state.get(preference),original);
    }
    cli.overrides={};
    cli.intercept=(_args,_opts,done)=>{done(Error('private diagnostic'),'private diagnostic','private diagnostic');return true;};
    await run('useAzureCli');
    cli.intercept=(_args,_opts,done)=>{done(null,'private diagnostic','');return true;};
    await run('useAzureCli');
    assert.match(messages.at(-1),/az login/);
    cli.intercept=undefined;
    cli.onIssue=()=>{cli.account={...valid,user:{type:'user',name:'other@example.org'}};};
    await run('useAzureCli');
    assert.deepEqual(state.get(preference),original);
    cli.onIssue=undefined;
    cli.account=valid;
    await run('useAzureCli');
    assert.deepEqual(state.get(preference),selected);
    inputs.push(tenant,principal);
    await run('checkSignIn');
    assert.deepEqual(state.get(preference),original);
});

test('Azure CLI never changes the saved sandbox account or falls back on reconnect or cleanup',async t=>{
    const cli=mockCli(t);
    const {inputs,run,session,manage,record,messages}=setup(t,true);
    inputs.push('dev',group);
    await manage(0,1);
    const valid=cli.account;
    for (const change of [{id:principal},{tenantId:principal},{user:{type:'user',name:'other@example.org'}}]) {
        cli.account={...valid,...change};
        await run('connect');
        assert.ok(!session.registration);
    }
    cli.account=valid;
    await run('connect');
    const {address,connectionToken}=session.registration;
    cli.overrides={subscription:principal};
    await once(new WebSocket(address+'/?tkn='+connectionToken),'close');
    assert.ok(!session.registration && !session.upgraded);
    assert.ok(messages.some(m=>m.includes('az login')));
    await manage(1,1);
    assert.equal(session.deleted,0);
    assert.ok(record().recovery);
    cli.overrides={};
    await manage(1,0);
    assert.equal(session.deleted,1);
    assert.deepEqual(session.requests,[]);
});

test('disconnect cancels a pending CLI lookup before reading the host key',async t=>{
    const cli=mockCli(t);
    const {inputs,run,session,manage,context}=setup(t,true);
    inputs.push('dev',group);
    await manage(0,1);
    const pending=Promise.withResolvers();
    let reads=0;
    context.secrets.get=()=>{reads++;};
    cli.intercept=(_,options,done)=>{
        options.signal.addEventListener('abort',()=>done(Error('private diagnostic'),'',''),{once:true});
        pending.resolve(options.signal);
        return true;
    };
    const connecting=run('connect');
    const signal=await pending.promise;
    await run('disconnect');
    await connecting;
    assert.ok(signal.aborted && !session.registration);
    assert.equal(reads,0);
    assert.deepEqual(session.requests,[]);
    cli.intercept=undefined;
    await manage(1,1);
    assert.equal(session.deleted,1);
});

test('an imported host uses the profile CLI selection while a direct URL skips Azure entirely', async t=>{
    const cli=mockCli(t);
    const {inputs,run,session,config,editor,secrets,reload}=setup(t,true);
    const dir=mkdtempSync(join(tmpdir(),'cli-assignment-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const map=join(dir,'sessions.json'),file=join(dir,'host.key');
    session.key='c'.repeat(64);
    session.connect=true;
    writeFileSync(map,JSON.stringify({demo:{host:'unit.eastus2.adcproxy.io',network:'public',sandbox_id:id}}));
    writeFileSync(file,session.key,{mode:0o600});
    await run('useAzureCli');
    inputs.push(map,'');
    await run('importWorkspace');
    assert.equal(secrets.size,1);
    rmSync(file);
    reload();
    editor.window.showInputBox=()=>assert.fail('Unexpected key prompt');
    await run('connect');
    const {address,connectionToken}=session.registration;
    await once(new WebSocket(address+'/?tkn='+connectionToken),'close');
    assert.ok(session.upgraded);
    assert.deepEqual(cli.scopes,[ingress,ingress]);
    await run('disconnect');
    await run('forget');
    const calls=cli.calls.length;
    config.hosts=[{target:'wss://example.org',auth:'none'}];
    await run('connect');
    assert.ok(session.registration);
    await run('disconnect');
    assert.equal(cli.calls.length,calls);
    assert.deepEqual(session.requests,[]);
});

test('cancelling the Azure CLI ingress check keeps the last verified preference',async t=>{
    const cli=mockCli(t);
    const {session,state,run}=setup(t);
    const original={tenant,clientId:principal};
    state.set(preference,original);
    cli.intercept=(args,options,done)=>{
        if (args[1]!=='get-access-token') return;
        session.cancel();
        assert.ok(options.signal.aborted);
        done(Error('private diagnostic'),'','');
        return true;
    };
    await run('useAzureCli');
    assert.deepEqual(state.get(preference),original);
    assert.deepEqual(session.requests,[]);
});
