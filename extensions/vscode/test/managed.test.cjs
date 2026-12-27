const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { WebSocket } = require('../../../packages/remote-ahp/node_modules/ws');
const { adapter } = require('./editor.cjs');
const { tenant, principal, id, group, ingress, mockCli, mockAgents } = require('./sandbox-fixture.cjs');

const endpoint = 'https://team.azure-api.net/enterprise';
const app = 'eeeeeeee-5555-4555-8555-555555555555';
const scope = 'api://' + app + '/Sandbox.Use';
const repo = 'https://dev.azure.com/fabrikam/team/_git/sample';
const sandbox = '/sandboxes/' + id;
const host = id + '--8080.westeurope.adcproxy.io';
const code = 'one-time-confirmation';
const login = 'https://logic-apis-westeurope.consent.azure-apim.net/login?data=private-state';
const preference = 'remote-ahp.microsoftConfig';
const apiSetting = 'sandboxes.managed.applicationId';
const tenantSetting = 'sandboxes.managed.tenantId';
const urlSetting = 'sandboxes.managed.endpoint';

function fixture(t, insiders = false) {
    const ui = adapter(t, insiders);
    const {config, workspaceConfig, state, secrets, editor, messages, run, choices, inputs} = ui;
    Object.assign(config, {[urlSetting]:endpoint, [apiSetting]:app, [tenantSetting]:tenant});
    Object.assign(workspaceConfig, {'sandboxes.mode':'direct', [urlSetting]:'https://other.test/enterprise',
        [apiSetting]:id, [tenantSetting]:principal, 'sandboxes.aca.workspaceProfile':'untrusted.yaml'});
    const account = {id:'stable',label:'Developer'};
    const profile = {tenant,owner:principal,group,disk:app,repository:repo,region:'westeurope',network:'public',hours:1,cpu:2,memoryGiB:4};
    const session = {connected:true,scopes:[],approvals:[],calls:[],progress:[],inputs:[],browser:[],profile};
    const record = () => [...state].find(([key])=>key.startsWith('remote-ahp.sandbox.'))?.[1];
    editor.ProgressLocation = {Notification:15};
    editor.window.withProgress = (_, run) => run({report: ({message}) => session.progress.push(message)},{
        onCancellationRequested(fn) { session.cancel = fn; return {dispose(){}}; }
    });
    editor.authentication.onDidChangeSessions = () => ({dispose(){}});
    editor.authentication.getSession = (_, scopes, options) => {
        const [requested, tenantHint] = scopes;
        assert.equal(tenantHint, 'VSCODE_TENANT:'+tenant);
        if (requested===scope || options.silent) assert.equal(options.account.id,account.id);
        session.scopes.push(requested);
        if (session.lost && options.silent) return;
        return {account:session.switchAccount ? {id:'other'} : account,accessToken:'synthetic-'+requested};
    };
    editor.chat.registerRemoteAgentHost = registration => {
        session.registration = registration;
        return {dispose() {delete session.registration;}};
    };
    editor.Uri = {parse: url=>url};
    editor.env.openExternal = url => {
        session.browser.push(url);
        return !session.noBrowser;
    };
    editor.window.showInformationMessage = (message, options, action) => {
        messages.push(message);
        if (action==='Check connection' && !session.skipCheck) {
            if (session.autoConfirm) session.connected=true;
            return action;
        }
        if (action==='Back to summary') {session.details=options.detail; return action;}
    };
    editor.window.showWarningMessage = (message, options, action, more) => {
        assert.ok(options.modal);
        session.approvals.push([message,options.detail,action]);
        if (session.inspect && more) {session.inspect=false; return more;}
        if (!session.decline) return action;
    };
    const input=editor.window.showInputBox;
    editor.window.showInputBox = options => {session.inputs.push(options);return input(options);};
    t.mock.method(globalThis,'fetch',async (url, options) => {
        const path = url.slice(endpoint.length);
        const {method,headers}=options;
        session.calls.push(method+' '+path);
        assert.ok(url.startsWith(endpoint+'/'));
        assert.equal(options.redirect,'error');
        assert.equal(headers.Authorization,'Bearer synthetic-'+scope);
        if (path!=='/profile') assert.equal(headers['X-Expected-Owner'],principal);
        const status = n=>new Response(null,{status:n});
        if (path==='/profile') return Response.json(profile);
        if (path==='/git') return Response.json({connected:session.connected});
        if (path==='/git/login') return Response.json({loginLink:session.link ?? login});
        if (path==='/git/confirm') {
            assert.equal(headers['X-Consent-Code'],code);
            session.connected = !session.rejectCode;
            return status(204);
        }
        assert.equal(headers['X-Workspace-Request'],record().recovery.owner.requestId);
        if (path==='/sandboxes') return Response.json({id},{status:201});
        assert.equal(record().recovery.owner.id,id);
        if (method==='DELETE') return status(session.blockDelete ? 403 : 410);
        if (path===sandbox) return Response.json({state:'Running'});
        if (path===sandbox+'/start') {session.verifier=headers['X-Host-Verifier']; return status(202);}
        if (path===sandbox+'/activate') {
            const entraId={enabled:true,tenantIds:[tenant],objectIds:[principal]};
            return Response.json({ports:[{port:8080,url:'https://'+(profile.domain?'workspace.'+profile.domain:host),
                auth:{anonymous:false,entraId}}]});
        }
        if (path===sandbox+'/checkout' && session.cancelCheckout) session.cancel();
        if (path===sandbox+'/git/write' && session.denyPush) return status(403);
        return status(204);
    });
    // Only the verified ACA destination may reach the bridge test server.
    t.mock.method(require('node:https'),'request',options=>{
        assert.equal(options.host,host);
        return require('node:http').request({host:'127.0.0.1',port:session.echoPort,headers:options.headers,path:options.path});
    });
    t.after(()=>{
        const printed = JSON.stringify([messages,[...state],session.approvals,session.details,session.progress,session.inputs]);
        assert.doesNotMatch(printed,/synthetic-|private-state|one-time-confirmation/);
        if (session.key) assert.ok(!printed.includes(session.key));
    });
    async function manage(...indexes) {choices.push(...indexes); await run('sandboxes');}
    async function create(...answers) {inputs.push('managed-test',...answers); await manage(0);}
    return {...ui,session,record,manage,create};
}

for (const insiders of [false,true]) for (const cli of [false,true]) {
    test('Managed checkout, reconnect, grants and cleanup in '+(insiders?'Insiders':'Marketplace')+' using '+(cli?'CLI':'Microsoft'), async t=>{
        const az=cli && mockCli(t,scope);
        const {session,create,run,choices,record,secrets,manage,reload,config}=fixture(t,insiders);
        await mockAgents(t,session,insiders);
        if (cli) await run('useAzureCli');
        session.connected=false;
        session.inspect=true;
        await create(code);
        assert.deepEqual(session.browser,[login]);
        const confirmation=session.inputs.at(-1);
        assert.equal(confirmation.password,true);
        assert.match(confirmation.prompt,/https:\/\/portal\.azure\.com\/.*code or consentCode.*Never paste the full URL/);
        assert.ok(confirmation.validateInput('https://portal.azure.com/?code='+code));
        assert.ok(session.details.includes(group) && session.details.includes(endpoint));
        assert.match(session.approvals.at(-1)[1], /temporary Git read.*dev\.azure\.com/);
        assert.deepEqual(session.calls.filter(x=>x.startsWith('POST')),['POST /git/login','POST /git/confirm','POST /sandboxes',
            ...['git/read','checkout','git/close','start','activate'].map(path=>'POST '+sandbox+'/'+path)]);
        assert.equal(record().provider,'managed');
        assert.equal(record().host.assignment.host,host);
        session.key=secrets.get(record().savedKey);
        assert.equal(secrets.size,1);
        assert.equal(createHash('sha256').update(session.key).digest('hex'),session.verifier);
        assert.deepEqual([...new Set(cli ? az.scopes : session.scopes)], [ingress,scope]);
        if (cli) assert.deepEqual(session.scopes,[]);
        const count=session.calls.length;
        await run('resetSignIn');
        reload();
        await run('connect');
        const {address,connectionToken}=session.registration;
        const socket=new WebSocket(address+'/?tkn='+connectionToken);
        await once(socket,'open');
        const message=JSON.stringify({jsonrpc:'2.0',method:'ping',id:1});
        socket.send(message);
        assert.equal((await once(socket,'message',{signal:AbortSignal.timeout(5000)}))[0].toString(),message);
        socket.close();
        await once(socket,'close');
        assert.equal(session.inputs.length,2);
        assert.equal(session.calls.length,count);
        choices.push(0,1);
        await run('managedGit');
        assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/write');
        assert.match(session.approvals.at(-1)[0],/push for 2 minutes/);
        assert.match(session.approvals.at(-1)[1],/Any process.*push/);
        await run('disconnect');
        await manage(2,1,0);
        assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/read');
        session.connected=false;
        await manage(2,1,2);
        assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/close');
        config['sandboxes.mode']='direct';
        await manage(1,2);
        assert.equal(session.calls.at(-1),'DELETE '+sandbox);
        assert.equal(record(),undefined);
        assert.equal(secrets.size,0);
    });
}

test('Managed is the default and only trusted user settings choose a mode or token recipient',async t=>{
    const {config,workspaceConfig,editor,run,create,manage,session,messages}=fixture(t);
    workspaceConfig['sandboxes.enterprise.endpoint']='https://other.test/enterprise';
    const pick=editor.window.showQuickPick;
    let items;
    editor.window.showQuickPick=options=>{items=options;};
    await manage();
    assert.deepEqual(items.map(item=>item.label),['Create Managed Sandbox...', 'Connect Managed Git...', 'Configure Sandbox Defaults...']);
    config['sandboxes.mode']='managed';
    await manage();
    assert.equal(items[0].label,'Create Managed Sandbox...');
    assert.ok(!items.some(x=>x.label.includes('from Git')));
    editor.window.showQuickPick=pick;
    delete config[urlSetting];
    await create();
    assert.match(messages.at(-1),/trusted Managed HTTPS endpoint/);
    config[urlSetting]=endpoint;
    config[tenantSetting]='malformed';
    await manage(1);
    assert.equal(session.scopes.length,0);
    await run('managedGit');
    assert.match(messages.at(-1),/Create a Managed sandbox/);
});

test('Direct is only offered for an unset mode with an absent gateway and permission to use Direct',async t=>{
    const {config,workspaceConfig,editor,manage,session}=fixture(t);
    for (const key of Object.keys(config)) delete config[key];
    const seen=[];
    editor.window.showQuickPick=items=>{seen.push(items.map(item=>item.label));};
    const fallback='Use Direct Mode for This Setup...';
    for (const [setting,value] of [[urlSetting,endpoint],[apiSetting,app],[tenantSetting,tenant], [urlSetting,{}],
        ['sandboxes.enterprise.endpoint',endpoint],['sandboxes.enterprise.applicationId',app],['sandboxes.enterprise.tenantId',tenant],
        ['sandboxes.mode','managed'],['sandboxes.mode','enterprise'],['sandboxes.mode','invalid'],
        ['sandboxes.allowDirect',false],['sandboxes.allowDirect','true']]) {
        config[setting]=value;
        await manage();
        assert.ok(!seen.at(-1).includes(fallback) && !seen.at(-1).includes('Create Sandbox...'),setting);
        delete config[setting];
    }
    config['sandboxes.mode']='direct';
    config['sandboxes.allowDirect']=false;
    workspaceConfig['sandboxes.allowDirect']=true;
    await manage();
    assert.deepEqual(seen.at(-1),['Configure Sandbox Defaults...']);
    delete config['sandboxes.mode'];
    delete config['sandboxes.allowDirect'];
    workspaceConfig['sandboxes.allowDirect']=false;
    await manage();
    assert.equal(seen.at(-1).at(-1),fallback);
    assert.deepEqual(session.calls,[]);
    assert.deepEqual(session.scopes,[]);
});

test('No partial, conflicting or malformed settings can redirect the gateway token or trigger a Direct retry', async t=>{
    const {config,manage,create,session,messages,editor}=fixture(t);
    const pick=editor.window.showQuickPick;
    const menus=[];
    editor.window.showQuickPick=items=>{menus.push(items);return pick(items);};
    const legacy='sandboxes.enterprise.';
    for (const values of [
        {[urlSetting]:endpoint,[legacy+'applicationId']:app},
        {[urlSetting]:endpoint,[apiSetting]:app,[legacy+'tenantId']:tenant},
        {[urlSetting]:endpoint,[apiSetting]:app,[legacy+'endpoint']:endpoint,[legacy+'applicationId']:id},
        {[urlSetting]:endpoint,[apiSetting]:app,[tenantSetting]:42},
        {[urlSetting]:'http://unsafe.test/enterprise',[apiSetting]:app}
    ]) {
        for (const key of Object.keys(config)) delete config[key];
        Object.assign(config,values);
        await create();
        assert.match(messages.at(-1),/trusted Managed HTTPS endpoint/);
        assert.ok(!menus.at(-1).some(item=>item.label.includes('Direct Mode')));
    }
    assert.equal(menus.length,5);
    assert.deepEqual(session.calls,[]);
    assert.deepEqual(session.scopes,[]);
    await manage(1);
    assert.deepEqual(session.browser,[]);
});

for (const insiders of [false,true]) test('Legacy mode, gateway, saved assignment and command alias preserve recovery in '+
    (insiders?'Insiders':'Marketplace'), async t=>{
    const {config,manage,create,session,record,choices,secrets,run,reload}=fixture(t,insiders);
    for (const key of [urlSetting,apiSetting,tenantSetting]) {
        config[key.replace('.managed.','.enterprise.')]=config[key];
        delete config[key];
    }
    config['sandboxes.mode']='enterprise';
    await create();
    assert.equal(record().provider,'managed');
    // Model a pre-upgrade record. Keep its recovery, host key and assignment untouched.
    record().provider='enterprise';
    record().description='Enterprise · westeurope · '+repo;
    const savedKey=record().savedKey;
    const key=secrets.get(savedKey);
    config['sandboxes.mode']='direct';
    config['sandboxes.allowDirect']=false;
    reload();
    choices.push(0,2);
    await run('enterpriseGit');
    assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/close');
    assert.equal(secrets.get(savedKey),key);
    assert.equal(record().host.savedKey,savedKey);
    await manage(0,2);
    assert.equal(session.calls.at(-1),'DELETE '+sandbox);
    assert.equal(secrets.size,0);
    assert.equal(record(),undefined);
});

test('Managed Git linking supports an interactive Microsoft consent without provisioning',async t=>{
    const {config,manage,session,messages,inputs,record}=fixture(t);
    delete config[tenantSetting];
    session.connected=false;
    session.autoConfirm=true;
    inputs.push(tenant);
    await manage(1);
    assert.match(messages.at(-1),/Managed Git connected/);
    assert.deepEqual(session.browser,[login]);
    assert.ok(!session.calls.includes('POST /git/confirm'));
    assert.equal(record(),undefined);
});

test('Managed browser rejects untrusted links and cancellation never provisions a sandbox',async t=>{
    const {session,create,record,messages}=fixture(t);
    session.connected=false;
    session.decline=true;
    await create();
    assert.equal(session.calls.at(-1),'GET /git');
    session.decline=false;
    session.link='https://other.test/login?data=private-state';
    await create();
    assert.deepEqual(session.browser,[]);
    delete session.link;
    session.noBrowser=true;
    await create();
    session.noBrowser=false;
    session.skipCheck=true;
    await create();
    session.skipCheck=false;
    await create();
    assert.ok(!session.calls.includes('POST /git/confirm'));
    session.rejectCode=true;
    await create(code);
    assert.match(messages.at(-1),/connecting Managed Git/);
    assert.equal(session.calls.at(-1),'GET /git');
    assert.equal(record(),undefined);
    assert.ok(!session.calls.includes('POST /sandboxes'));
});

test('Managed verifies original account, target and tenant before requesting changes',async t=>{
    const {config,session,create,state,record,manage,messages,inputs}=fixture(t);
    state.set(preference,{tenant:principal});
    await create();
    assert.equal(session.scopes.length,0);
    state.set(preference,{tenant});
    session.profile.tenant=principal;
    await create();
    assert.equal(session.calls.at(-1),'GET /profile');
    session.profile.tenant=tenant;
    session.lost=true;
    await create();
    assert.equal(record(),undefined);
    session.lost=false;
    Object.assign(session.profile,{network:'private',ip:'10.0.0.1',domain:'team.westeurope.azurecontainerapps.io'});
    await create();
    assert.equal(record().host.assignment.ip,'10.0.0.1');
    const count=session.calls.length;
    session.decline=true;
    await manage(2,1,1);
    session.decline=false;
    await manage(2,1,9);
    config[apiSetting]=id;
    await manage(2,1);
    assert.match(messages.at(-1),/Git access unconfirmed/);
    config[apiSetting]=app;
    config[urlSetting]='https://other.test/enterprise';
    await manage(2,2);
    assert.ok(record().host);
    config[urlSetting]=endpoint;
    session.switchAccount=true;
    await manage(2,1,0);
    assert.equal(session.calls.length,count);
    assert.deepEqual(inputs,[]);
    session.switchAccount=false;
    session.denyPush=true;
    await manage(2,1,1);
    assert.match(messages.at(-1),/Git access unconfirmed/);
});

test('Managed journal survives ambiguous rollback and supports a later cleanup',async t=>{
    const {session,create,manage,record,secrets,messages,run}=fixture(t);
    session.cancelCheckout=true;
    session.blockDelete=true;
    await create();
    assert.ok(session.calls.includes('POST '+sandbox+'/git/close'));
    assert.equal(record().host,undefined);
    assert.equal(secrets.size,0);
    assert.match(messages.at(-1),/retry cleanup/);
    await run('managedGit');
    assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/close');
    session.blockDelete=false;
    await manage(2,0);
    assert.equal(record(),undefined);
    await create();
    assert.equal(record(),undefined);
});

test('Managed Git access cannot run concurrently with setup',async t=>{
    const {editor,create,run,messages,session}=fixture(t);
    session.connected=false;
    editor.env.openExternal=async () => {
        await run('managedGit');
        return false;
    };
    await create();
    assert.match(messages.join('\n'),/Finish the current operation/);
    assert.ok(!session.calls.includes('POST /sandboxes'));
});

// The registry is an internal extension composition point, never an exported
// VSIX command or a path a workspace can supply.
if (process.env.REMOTE_AHP_SOURCE) test('A second built-in Managed adapter owns its lifecycle independently of Azure',async t=>{
    const {context,session,choices,inputs,record,config,secrets}=fixture(t);
    const {sandboxes}=require('../dist/sandboxes');
    const recovery={workspace:'example'};
    const operations=[];
    const other={
        mode:'managed',id:'example',createDescription:'Example workspace',linkDescription:'Example credentials',
        hasSettings:()=>true,
        load:()=>({
            async link(){operations.push('link');},
            async prepare(){
                operations.push('prepare');
                return {summary:'Example',detail:'Example',approve:'Create example',
                    async create(hooks){
                        await hooks.checkpoint(recovery,'Example');
                        await hooks.saveKey({target:'wss://example.test/',auth:'token'},'example-key');
                    }};
            },
            async access(name,value,canGrant){operations.push(['access',name,value,canGrant]);},
            async remove(value){operations.push(['remove',value]);}
        })
    };
    async function pick(...indexes) {
        choices.push(...indexes);
        await sandboxes(context,[],new AbortController(),{namespace:'remoteAhp',connectionHint:'Example'},undefined,[other]);
    }
    await pick(1);
    inputs.push('custom');
    await pick(0);
    assert.equal(record().provider,other.id);
    assert.equal(secrets.get(record().savedKey),'example-key');
    config['sandboxes.mode']='direct';
    await pick(0,1);
    await pick(0,2);
    assert.deepEqual(operations,['link','prepare',['access','custom',recovery,true],['remove',recovery]]);
    assert.deepEqual(session.scopes,[]);
    assert.deepEqual(session.calls,[]);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
});
