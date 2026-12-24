const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Writable, Readable } = require('node:stream');
const { once, EventEmitter } = require('node:events');
const { join, delimiter, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { WebSocket, WebSocketServer } = require('../../../packages/remote-ahp/node_modules/ws');
const { adapter } = require('./editor.cjs');
const { createHash, randomBytes } = require('node:crypto');
const { spawn: spawnFixture, execFileSync } = require('node:child_process');

const tenant = 'aaaaaaaa-1111-4111-8111-111111111111', principal = 'bbbbbbbb-2222-4222-8222-222222222222';
const subscription = 'cccccccc-3333-4333-8333-333333333333', id = 'dddddddd-4444-4444-8444-444444444444';
const base = '/subscriptions/' + subscription + '/resourceGroups/group/providers/';
const group = base + 'Microsoft.App/sandboxGroups/approved';
const identity = base + 'Microsoft.ManagedIdentity/userAssignedIdentities/inference';
const management = 'https://management.azuredevcompute.io/.default', ingress = 'https://auth.adcproxy.io/.default';
const devops = '499b84ac-1321-427f-aa17-267ca6975798';
const repoScope = devops + '/.default';
const privateRepo = 'https://dev.azure.com/fabrikam/Project%20One/_git/App';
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
    const scopes = new Map([[devops,repoScope],['https://auth.adcproxy.io',ingress],['https://graph.microsoft.com/',graph],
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
    const store = ui.context.secrets.store;
    ui.context.secrets.store = (key,value) => {
        if (session.verifier) assert.equal(createHash('sha256').update(value).digest('hex'),session.verifier);
        session.key = value;
        return store(key,value);
    };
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
    editor.window.showWarningMessage = (message, options, action, more) => {
        assert.ok(options.modal);
        session.approvals.push({message, detail:options.detail, action, more});
        if (session.inspectDetails) {
            session.inspectDetails = false;
            return more;
        }
        return session.decline ? undefined : action;
    };
    editor.window.showInformationMessage = (message, options, action) => {
        messages.push(message);
        if (action === 'Back to summary') {
            session.details = options.detail;
            return session.cancelDetails ? undefined : action;
        }
        if (action === 'Connect') {
            assert.ok(options.modal);
            session.handoff = options.detail;
        }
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
        if (url.startsWith('https://dev.azure.com/')) {
            assert.equal(options.credentials,'omit');
            assert.equal(options.headers.Authorization,'Bearer synthetic-'+repoScope);
            assert.ok(session.approvals[0].detail.includes(privateRepo));
            return session.azure(url,options);
        }
        if (session.github && (url.startsWith('https://api.github.com/') || url.startsWith('https://raw.githubusercontent.com/'))) {
            assert.equal(options.headers.Authorization, undefined);
            assert.equal(options.credentials, 'omit');
            return session.github(url);
        }
        const user = url === 'https://graph.microsoft.com/v1.0/me?$select=id' ||
            url === 'https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName';
        if (!user) assert.equal(url,'https://management.azure.com'+group+'?api-version=2026-07-01');
        assert.ok(options.headers.Authorization==='Bearer synthetic-'+(user?graph:arm));
        return {ok:!session.deny, json:async()=>user ? { id:principal, displayName:'Ada Dev', mail:'ada@example.org' } : info};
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
        assert.equal(options.hostname,'management.' + info.location + '.azuredevcompute.io');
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
            session.request = request;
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
            assert.notEqual(name,'host.key');
            if (name==='host.sha256') session.verifier = data.toString();
            else if (name==='checkout.mjs' || name==='configure.sh') session[name] = data;
            else if (name==='runtime.json') session.runtime = JSON.parse(data.toString());
            else assert.ok(data.length > 0);
            return {success:true,bytesWritten:data.length};
        }
        if (path.endsWith('/ports')) return {ports};
        assert.ok(!data.includes('synthetic-'));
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
        ports = [{...body,url:'https://unit.'+(info.properties.defaultDomain ?? info.location + '.adcproxy.io')}];
        return {ports};
    }
    t.mock.method(require('node:https'),'request',(options,done)=>{
        if (options.host === 'unit.' + info.location + '.adcproxy.io') {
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
        if (session.execPort && options.host === 'management.' + info.location + '.azuredevcompute.io') {
            assert.equal(options.headers.Authorization,'Bearer synthetic-'+management);
            assert.ok(options.path.includes('/'+id+'/exec/stream?'));
            return require('node:http').request({host:'127.0.0.1',port:session.execPort,headers:options.headers,path:options.path});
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
        const printed = JSON.stringify([messages,[...state],session.approvals,session.details,session.handoff,session.progress]);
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
    const preview = session.approvals[0];
    assert.match(preview.message,/billable/);
    assert.match(preview.detail,/Public internet address.*Entra allows only Developer/);
    assert.match(preview.detail,/No model/);
    assert.match(preview.detail,/15 idle minutes.*one hour after creation.*Disconnect/);
    assert.match(preview.detail,/Secret Storage/);
    assert.equal(preview.more,'Show details');
    assert.ok(![principal,subscription,tenant].some(value=>preview.detail.includes(value)));
    assert.match(session.handoff,insiders?/in this Agents window/:/separate Agents window.*Keep this window open/);
    assert.deepEqual(session.progress.slice(-4),['creation','host setup','ingress verification','credential storage']);
    assert.deepEqual(session.uploads,['runtime.json','ingress.mjs','setup.sh','stage-host.sh','configure.sh','start.sh','resolve.sh','host.sha256']);
    assert.match(session.runtime.image,/devcontainers\/base@sha256:/);
    assert.equal(session.runtime.user,'acadev');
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

test('rejects an ambiguous group, an inconsistent management endpoint, failed reads and a different Microsoft account',async t=>{
    const {create,session,info,record}=setup(t);
    session.switchAt=graph;
    await create();
    session.switchAt=undefined;
    session.deny=true;
    await create();
    session.deny=false;
    info.properties.managementEndpoint='https://management.westus.azuredevcompute.io';
    await create();
    delete info.properties.managementEndpoint;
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
const groupSetting = 'sandboxes.aca.groupResourceId', accountSetting = 'sandboxes.aca.foundryAccount';
const identitySetting = 'sandboxes.aca.managedIdentity', vnetSetting = 'sandboxes.aca.vnetConnection';
const profileSetting = 'sandboxes.aca.workspaceProfile';

for (const insiders of [false,true]) test('bare devcontainer selection keeps the project and network private in '+(insiders?'Insiders':'Marketplace'),async t=>{
    const {session,state,manage,editor,inputs,record}=setup(t,insiders);
    state.set(preference,{tenant});
    const fsPath=join(__dirname,'../../../demos/dotnet/.devcontainer/devcontainer.json');
    editor.window.showOpenDialog=()=>[{scheme:'vscode-remote',fsPath}];
    await manage(2);
    assert.equal(session.created,0);
    editor.window.showOpenDialog=()=>[{scheme:'file',fsPath}];
    inputs.push('empty',group);
    await manage(2);
    assert.equal(session.created,1);
    assert.match(session.runtime.image,/devcontainers\/dotnet@sha256:/);
    assert.deepEqual(session.runtime.feeds,[]);
    assert.deepEqual(session.policy,{defaultAction:'Deny'});
    assert.ok(!session.uploads.includes('Program.cs'));
    assert.equal(record().host.foundryModel,undefined);
    await manage(1,1);
});

for (const insiders of [false,true]) test('provision the .NET profile from a trusted local picker in '+(insiders?'Insiders':'Marketplace'), async t=>{
    const {session,state,manage,config,editor,info,inputs,record}=setup(t,insiders);
    state.set(preference,{tenant});
    info.identity={userAssignedIdentities:{[identity]:{}}};
    const path=join(__dirname,'../../../demos/dotnet/sandbox.json');
    Object.assign(config,{[groupSetting]:group,[identitySetting]:identity,[accountSetting]:'teamfoundry'});
    editor.window.showOpenDialog=()=>undefined;
    await manage(3);
    assert.equal(session.created,0);
    editor.window.showOpenDialog=()=>[{scheme:'file',fsPath:path}];
    inputs.push('dotnet');
    session.inspectDetails=true;
    await manage(3);
    assert.equal(session.created,1);
    assert.match(session.runtime.image,/devcontainers\/dotnet@sha256/);
    assert.equal(session.runtime.author.name,'Remote AHP Agent');
    assert.deepEqual(session.runtime.feeds,['https://api.nuget.org/v3/index.json']);
    assert.equal(session.policy.rules[1].match.host,'api.nuget.org');
    assert.match(session.details,/postCreateCommand|restore/);
    assert.match(session.details,/Program.cs/);
    assert.ok(session.uploads.includes('Program.cs'));
    assert.equal(record().host.foundryModel.displayName,'ACA Foundry nano');
    await manage(2,1);
});

test('profile defaults verify caller attribution and attached identities before approval',async t=>{
    const {session,state,manage,config,info,inputs,messages,workspaceConfig}=setup(t);
    const root=mkdtempSync(join(tmpdir(),'profiles-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const path=join(root,'sandbox.json');
    const remote={provider:'azureRepos',organization:'org',project:'project',repository:'sample',access:'push',identityResourceId:identity};
    state.set(preference,{tenant});
    config[profileSetting]=path;
    workspaceConfig[profileSetting]='/untrusted';
    inputs.push('dev');
    await manage(0);
    assert.match(messages.at(-1),/Invalid sandbox profile/);
    writeFileSync(path,JSON.stringify({version:1,git:{author:'developer',remote}}));
    inputs.push('dev',group);
    await manage(0);
    assert.match(messages.at(-1),/identity attached/);
    assert.equal(session.approvals.length,0);
    info.identity={userAssignedIdentities:{[identity]:{}}};
    inputs.push('dev',group);
    await manage(0,0);
    assert.match(session.approvals[0].detail,/Git push.*dev.azure.com/);
    assert.match(session.approvals[0].detail,/Ada Dev/);
    assert.equal(session.runtime.author.email,'ada@example.org');
    assert.equal(session.policy.rules.length,3);
    await manage(2,1);
});

for (const insiders of [false,true]) test('user defaults shorten Azure CLI creation in '+(insiders?'Insiders':'Marketplace'),async t=>{
    mockCli(t);
    const {editor,inputs,session,manage,state,record,info,config,workspaceConfig}=setup(t,insiders);
    let opened;
    editor.commands.executeCommand=(...args)=>{opened=args;};
    await manage(1);
    assert.deepEqual(opened,['workbench.action.openSettings',(insiders?'remoteAhpInsiders':'remoteAhp')+'.sandboxes']);
    assert.equal(session.requests.length,0);
    state.set(preference,selected);
    info.identity={userAssignedIdentities:{[identity]:{}}};
    Object.assign(config,{[groupSetting]:group,[accountSetting]:'teamfoundry',[identitySetting]:'Inference'});
    Object.assign(workspaceConfig,{[groupSetting]:group+'/other',[accountSetting]:'untrusted',[identitySetting]:'other'});
    inputs.push('dev');
    session.inspectDetails=true;
    const input=t.mock.method(editor.window,'showInputBox');
    const pick=t.mock.method(editor.window,'showQuickPick');
    await manage(0);
    assert.equal(input.mock.callCount(),1);
    assert.equal(pick.mock.callCount(),1);
    assert.equal(session.approvals.length,2);
    const summary=session.approvals[0].detail;
    assert.match(summary,/dev@example.org \(Azure CLI\)/);
    assert.match(summary,/teamfoundry via inference/);
    assert.deepEqual(session.approvals[0],session.approvals[1]);
    for (const item of [identity,subscription,principal,tenant,'8080']) {
        assert.ok(!summary.includes(item));
        assert.ok(session.details.includes(item));
    }
    assert.equal(session.created,1);
    assert.equal(record().host.foundryAccount,'teamfoundry');
    assert.equal(session.policy.rules[0].action.headers[1].valueRef.managedIdentityRef.identityResourceId,identity);
    await manage(2,1);
    assert.equal(session.deleted,1);
});

test('viewing details, backing out and declining the summary never approve creation',async t=>{
    const {session,create,record,secrets}=setup(t);
    session.inspectDetails=true;
    session.cancelDetails=true;
    await create();
    assert.match(session.details,/host key/);
    assert.equal(session.approvals.length,1);
    session.cancelDetails=false;
    session.inspectDetails=true;
    session.decline=true;
    await create();
    assert.equal(session.approvals.length,3);
    assert.equal(session.created,0);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
});

test('one-off creation ignores all defaults and never changes them',async t=>{
    const {inputs,manage,session,config,info,record}=setup(t);
    info.identity={userAssignedIdentities:{[identity]:{}}};
    const original={[groupSetting]:group+'-other',[accountSetting]:'another',[identitySetting]:'different',[vnetSetting]:'existing'};
    Object.assign(config,original);
    inputs.push('once',tenant,group);
    await manage(1,0,0);
    assert.equal(session.created,1);
    assert.equal(record().host.foundryAccount,undefined);
    assert.deepEqual(config,original);
    await manage(2,1);
});

test('invalid defaults and mismatched or ambiguous identities stop before approval',async t=>{
    const {session,config,state,inputs,manage,info,messages}=setup(t);
    state.set(preference,{tenant});
    async function reject(settings, reason) {
        for (const key of Object.keys(config)) delete config[key];
        Object.assign(config,settings);
        inputs.push('dev');
        await manage(0);
        assert.match(messages.at(-1),reason);
        assert.match(messages.at(-1),/Configure Sandbox Defaults/);
        assert.equal(session.approvals.length,0);
        assert.equal(session.created,0);
    }
    await reject({[groupSetting]:group+'?query'},/resource ID/);
    await reject({[accountSetting]:'teamfoundry'},/resource ID/);
    await reject({[groupSetting]:group,[accountSetting]:'https://wrong'},/account name/);
    await reject({[groupSetting]:group,[vnetSetting]:'?'},/VNet connection name/);
    await reject({[groupSetting]:group,[accountSetting]:'teamfoundry'},/requires a managed identity/);
    info.identity={userAssignedIdentities:{[identity]:{},[identity.replace('/group/','/another/')]:{}}};
    await reject({[groupSetting]:group,[identitySetting]:'unknown'},/exactly one/);
    await reject({[groupSetting]:group,[identitySetting]:'inference'},/exactly one/);
    config[identitySetting]=identity;
    inputs.push('dev','teamfoundry');
    await manage(0);
    assert.equal(session.created,1);
    await manage(2,1);
});

test('private defaults keep both approved IP prompts and require explicit identity selection when unset',async t=>{
    const {session,config,state,inputs,manage,info,record}=setup(t);
    state.set(preference,{tenant});
    Object.assign(info.properties,{publicNetworkAccess:'Disabled',environmentId:'private',defaultDomain:'team.eastus2.azurecontainerapps.io'});
    info.identity={userAssignedIdentities:{[identity]:{}}};
    Object.assign(config,{[groupSetting]:group,[accountSetting]:'teamfoundry',[vnetSetting]:'private'});
    inputs.push('dev','10.1.1.5','10.1.1.8');
    session.inspectDetails=true;
    await manage(0,1);
    assert.match(session.approvals[0].detail,/Private network only/);
    assert.match(session.details,/VNet connection private/);
    assert.doesNotMatch(session.details,/10\.1\.1\./);
    assert.equal(record().host.assignment.ip,'10.1.1.5');
    assert.equal(record().host.foundryAccount,'teamfoundry');
    await manage(2,1);
});

async function mockAgents(t,session,insiders) {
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
}

for (const insiders of [false,true]) test('Azure CLI creates, reconnects after reload and deletes in '+(insiders?'Insiders':'Marketplace'),async t=>{
    const cli=mockCli(t);
    const {session,record,inputs,run,manage,editor,state,secrets,reload} = setup(t,insiders);
    await mockAgents(t,session,insiders);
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

for (const insiders of [false,true]) {
    const edition = insiders ? 'Insiders' : 'Marketplace';
    test(edition + ' loads the .NET YAML from a folder in West Europe and saves the region for removal', async t => {
        const {session,info,state,editor,manage,inputs,config,record,reload,messages}=setup(t,insiders);
        state.set(preference,{tenant});
        info.location='westeurope';
        info.properties.managementEndpoint='https://management.westeurope.azuredevcompute.io';
        info.identity={userAssignedIdentities:{[identity]:{}}};
        Object.assign(config,{[groupSetting]:group,[identitySetting]:identity,[accountSetting]:'teamfoundry',
            [profileSetting]:'/this/should/be/overridden'});
        editor.window.showOpenDialog = options => {
            assert.equal(options.canSelectFolders,true);
            return [{scheme:'file',fsPath:join(__dirname,'../../../demos/dotnet')}];
        };
        inputs.push('hello');
        session.inspectDetails=true;
        await manage(4);
        assert.equal(session.created,1,JSON.stringify(messages));
        assert.equal(record().recovery.owner.region,'westeurope');
        assert.equal(record().host.assignment.host,'unit.westeurope.adcproxy.io');
        assert.equal(record().host.foundryModel.displayName,'ACA Foundry nano');
        assert.deepEqual(session.runtime.feeds,[]);
        assert.match(session.runtime.image,/devcontainers\/dotnet@sha256/);
        assert.match(session.approvals[0].detail,/westeurope.*2 vCPUs, 4 GiB/);
        assert.match(session.approvals[0].detail,/restore Hello.csproj/);
        assert.match(session.details,/\.devcontainer\/devcontainer.json/);
        assert.match(session.details,/Program.cs/);
        assert.equal(session.policy.rules[1].match.host,'api.nuget.org');
        assert.equal(session.policy.rules[1].match.scheme,'https');
        assert.ok(!session.uploads.some(name=>/yaml|check.mts/.test(name)));
        assert.ok(session.uploads.includes('Hello.csproj'));
        reload();
        await manage(2,1);
        assert.equal(session.deleted,1);
    });

    test(edition + ' checks out a pinned public Git source with no local project upload', async t => {
        const {session,info,state,manage,inputs,config,record,messages,reload,run,editor}=setup(t,insiders);
        await mockAgents(t,session,insiders);
        state.set(preference,{tenant});
        info.location='westeurope';
        config[groupSetting]=group;
        const sha='a'.repeat(40);
        const urls=[];
        session.github = url => {
            urls.push(url);
            if(url==='https://api.github.com/repos/owner/repo/commits/HEAD') return new Response(sha);
            assert.ok(url.startsWith('https://raw.githubusercontent.com/owner/repo/'+sha+'/'));
            if(url.endsWith('/remote-ahp.yaml')) return new Response('version: 1\nsandbox:\n  aca:\n    resources: {cpu: 4000m, memory: 8192Mi}');
            if(url.endsWith('/.devcontainer.json')) return new Response('{"image":"mcr.microsoft.com/devcontainers/base:ubuntu","postCreateCommand":"echo ready"}');
            return new Response(null,{status:404});
        };
        inputs.push('https://github.com/owner/repo','git');
        await manage(5);
        assert.equal(session.created,1,JSON.stringify(messages));
        assert.equal(session.request.resources.cpu,'4000m');
        assert.match(session.approvals[0].detail,/4 vCPUs, 8 GiB/);
        assert.match(session.approvals[0].detail,/echo ready/);
        assert.ok(session.approvals[0].detail.includes(sha));
        assert.equal(session.runtime.checkout.commit,sha);
        assert.equal(session.runtime.checkout.git,'https://github.com/owner/repo.git');
        assert.equal(session.uploads.length,8);
        assert.deepEqual(session.policy.rules.map(rule=>rule.match.path),['/owner/repo.git/info/refs','/owner/repo.git/git-upload-pack']);
        assert.ok(!JSON.stringify(record()).includes(sha));
        assert.equal(urls.length,4);
        editor.window.showInputBox=()=>assert.fail('Unexpected prompt on reconnect');
        const previous=session.key;
        let local;
        for(let attempt=0;attempt<2;attempt++) {
            reload();
            await run('connect');
            assert.ok(session.registration);
            const {address,connectionToken}=session.registration;
            assert.notEqual(connectionToken,local);
            local=connectionToken;
            session.upgraded=false;
            const socket = new WebSocket(address+'/?tkn='+connectionToken);
            await once(socket,'open');
            const ping=JSON.stringify({jsonrpc:'2.0',id:attempt+1,method:'ping'});
            const reply=once(socket,'message',{signal:AbortSignal.timeout(5000)});
            socket.send(ping);
            assert.equal((await reply)[0].toString(),ping);
            assert.equal(session.upgraded,true);
            socket.close();
            await once(socket,'close');
            await run('disconnect');
        }
        assert.equal(urls.length,4);
        assert.equal(session.key,previous);
        assert.equal(session.created,1);
        await manage(2,1);
        assert.equal(session.deleted,1);
    });
}

test('approved VNet is independent of ingress and a YAML request cannot switch it', async t => {
    const {session,editor,state,config,manage,inputs,messages}=setup(t);
    state.set(preference,{tenant});
    const dir=mkdtempSync(join(tmpdir(),'ahp-yaml-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const path=join(dir,'remote-ahp.yaml');
    config[groupSetting]=group;
    editor.window.showOpenDialog = options => {
        assert.ok(options.filters['Workspace profiles'].includes('yaml'));
        return [{scheme:'file',fsPath:path}];
    };
    writeFileSync(path,'version: 1\nsandbox:\n  aca:\n    ports: [{port: 80}]\n');
    inputs.push('dev');
    await manage(3);
    assert.match(messages.at(-1),/sandbox.aca/);
    writeFileSync(path,'version: 1\nsandbox:\n  aca:\n    customerVnetConnectionName: approved\n');
    inputs.push('dev');
    await manage(3);
    assert.match(messages.at(-1),/VNet connection/);
    assert.equal(session.approvals.length,0);
    assert.equal(session.requests.length,0);
    config[vnetSetting]='approved';
    config[profileSetting]=path;
    inputs.push('dev');
    await manage(0);
    assert.equal(session.created,1,JSON.stringify(messages));
    assert.equal(session.request.vnetConnectionName,'approved');
    assert.match(session.approvals[0].detail,/Outbound VNet connection approved/);
    assert.match(session.approvals[0].detail,/Public internet address/);
    await manage(2,1);
});
// Only the services are fixtures. The real SDK sends its non-terminal exec
// frames over loopback and the uploaded helper performs the actual shallow fetch.
async function mockCheckout(t,session) {
    const root=mkdtempSync(join(tmpdir(),'ahp-azrepo-'));
    const origin=join(root,'origin'), workspace=join(root,'workspace'), helper=join(root,'checkout.mjs');
    const env={...process.env,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'.gitconfig'),
        GIT_TERMINAL_PROMPT:'0',NO_PROXY:'127.0.0.1'};
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    mkdirSync(origin);
    mkdirSync(workspace);
    const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim();
    git(origin,'init','-q','-b','main');
    git(origin,'config','user.email','fixture@example.org');
    git(origin,'config','user.name','Fixture');
    const contents=randomBytes(85_000);
    writeFileSync(join(origin,'sample.bin'),contents);
    git(origin,'add','.');
    git(origin,'commit','-qm','first');
    git(origin,'commit','--allow-empty','-qm','reviewed');
    const commit=git(origin,'rev-parse','HEAD');
    const server=new WebSocketServer({host:'127.0.0.1',port:0});
    t.after(()=>{for(const connection of server.clients)connection.terminate();server.close();});
    await once(server,'listening');
    session.execPort=server.address().port;
    server.on('connection',client=>{
        const send=obj=>client.send(JSON.stringify(obj));
        let child;
        client.on('close',()=>child?.kill());
        client.on('message',bytes=>{
            assert.ok(!bytes.includes('synthetic-'));
            const msg=JSON.parse(bytes.toString());
            if(msg.type==='start'){
                assert.equal(msg.start.command,'docker');
                assert.equal(msg.start.tty,false);
                assert.equal(msg.start.stdin,true);
                assert.deepEqual(msg.start.args.slice(-2),['/run/remote-ahp/checkout.mjs',commit]);
                writeFileSync(helper,session['checkout.mjs']);
                send({type:'session_id',data:'test'});
                child=spawnFixture(process.execPath,[helper,commit],{cwd:workspace,env});
                child.stdout.on('data',chunk=>send({type:'stdout',data:chunk.toString('base64')}));
                child.once('close',exitCode=>send({type:'exit_code',exitCode}));
            }else{
                assert.equal(msg.type,'stdin');
                const data=Buffer.from(msg.data,'base64');
                assert.ok(!data.includes('synthetic-'));
                child.stdin.write(data);
            }
        });
    });
    return {
        commit,
        uploadPack(options) {
            const refs=options.method==='GET';
            const data=execFileSync('git',['upload-pack','--stateless-rpc',...(refs?['--advertise-refs']:[]),origin],
                {env,input:options.body});
            const body=refs?Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'),data]):data;
            return new Response(body,{headers:{'Content-Type':options.headers.Accept}});
        },
        verify(){
            const configure=session['configure.sh'].toString().split("ahp-workspace node -e '")[1].split("' < runtime.json")[0];
            execFileSync(process.execPath,['-e',configure],{cwd:workspace,env,input:JSON.stringify(session.runtime)});
            assert.equal(git(workspace,'rev-parse','HEAD'),commit);
            assert.equal(git(workspace,'rev-list','--count','HEAD'),'1');
            assert.equal(git(workspace,'remote','get-url','origin'),privateRepo);
            assert.ok(!git(workspace,'config','--local','--list').includes('synthetic-'));
            assert.deepEqual(readFileSync(join(workspace,'sample.bin')),contents);
        }
    };
}

for(const insiders of [false,true]) for (const useCli of [false,true]) {
    const target=(insiders?'Insiders':'Marketplace')+(useCli?' CLI':' Microsoft');
    test(target+' reads private Azure Repos after consent and reconnects without Git credentials',async t=>{
        const cli=useCli && mockCli(t);
        const {session,config,state,inputs,manage,record,messages,run,reload,editor}=setup(t,insiders);
        const fixture=await mockCheckout(t,session);
        const {commit}=fixture;
        await mockAgents(t,session,insiders);
        state.set(preference,useCli?selected:{tenant});
        config[groupSetting]=group;
        inputs.push(privateRepo.replace('https://','https://fabrikam@'),'private');
        let reads=0,requests=0;
        session.azure=(value,options)=>{
            const url=new URL(value);
            if(url.pathname.includes('/_apis/')) {
                assert.equal(session.created,0);
                assert.equal(session.approvals.length,1);
                if(url.pathname.endsWith('/commits'))return Response.json({value:[{commitId:commit}]});
                assert.equal(url.searchParams.get('versionDescriptor.version'),commit);
                reads++;
                return new Response(null,{status:404});
            }
            assert.equal(session.created,1);
            assert.equal(session.approvals.length,2);
            assert.equal(value,privateRepo+(!requests++?'/info/refs?service=git-upload-pack':'/git-upload-pack'));
            return fixture.uploadPack(options);
        };
        await manage(5);
        assert.ok(record()?.host,JSON.stringify(messages));
        assert.equal(reads,3);
        assert.ok(requests===2 || requests===3);
        fixture.verify();
        assert.equal(session.approvals[0].action,'Read repository');
        assert.ok(session.approvals[1].detail.includes(commit));
        assert.match(session.approvals[1].detail,/No local checkout/);
        assert.equal(session.runtime.checkout.git,privateRepo);
        assert.ok(session.uploads.includes('checkout.mjs'));
        assert.ok(!JSON.stringify([record(),session.policy]).includes('dev.azure.com'));
        const scopes=cli?cli.scopes:session.requests;
        assert.equal(scopes.filter(scope=>scope===repoScope).length,2);
        const beforeReconnect=scopes.length;
        reload();
        editor.window.showInputBox=()=>assert.fail('Unexpected key prompt');
        await run('connect');
        const {address,connectionToken}=session.registration;
        const socket=new WebSocket(address+'/?tkn='+connectionToken);
        await once(socket,'open');
        const ping=JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'});
        const reply=once(socket,'message',{signal:AbortSignal.timeout(5000)});
        socket.send(ping);
        assert.equal((await reply)[0].toString(),ping);
        socket.close();
        await once(socket,'close');
        await run('disconnect');
        assert.deepEqual(scopes.slice(beforeReconnect),useCli?[ingress]:[ingress,ingress]);
        await manage(2,1);
        assert.equal(session.deleted,1);
        assert.equal(scopes.filter(scope=>scope===repoScope).length,2);
        if(useCli)assert.deepEqual(session.requests,[]);
    });
}

test('declined Azure Repos read or changed account never sends metadata or creates a sandbox',async t=>{
    const {session,config,state,inputs,manage}=setup(t);
    state.set(preference,{tenant});
    config[groupSetting]=group;
    let contact=0;
    session.azure=()=>{contact++;throw Error('private diagnostic');};
    session.decline=true;
    inputs.push(privateRepo,'private');
    await manage(5);
    assert.ok(!session.requests.includes(repoScope));
    session.decline=false;
    session.switchAt=repoScope;
    inputs.push(privateRepo,'private');
    await manage(5);
    assert.ok(session.requests.includes(repoScope));
    assert.equal(contact,0);
    assert.equal(session.created,0);
});

test('Azure Repos token loss after approval rolls back before publishing ingress',async t=>{
    const {session,config,state,inputs,manage,record,secrets}=setup(t);
    config[groupSetting]=group;
    state.set(preference,{tenant});
    inputs.push(privateRepo,'private');
    session.azure=url=>{
        session.switchAt=repoScope;
        return url.includes('/commits?')?Response.json({value:[{commitId:'a'.repeat(40)}]}):new Response(null,{status:404});
    };
    await manage(5);
    assert.equal(session.created,1);
    assert.equal(session.deleted,1);
    assert.equal(secrets.size,0);
    assert.equal(record(),undefined);
    assert.ok(!session.uploads.includes('host.sha256'));
});
