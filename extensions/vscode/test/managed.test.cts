const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { WebSocket, WebSocketServer } = require('../../../packages/remote-ahp/node_modules/ws');
const { adapter } = require('./editor.cts');
const { tenant, principal, id, group, ingress, mockCli, mockAgents, captureLauncher } = require('./sandbox-fixture.cts');

const endpoint = 'https://team.azure-api.net/enterprise';
const app = 'eeeeeeee-5555-4555-8555-555555555555';
const scope = 'api://' + app + '/Sandbox.Use';
const repo = 'https://dev.azure.com/fabrikam/team/_git/sample';
const sandbox = '/sandboxes/' + id;
const host = id + '--8080.westeurope.adcproxy.io';
const code = 'one-time-confirmation';
const login = 'https://logic-apis-westeurope.consent.azure-apim.net/login?data=private-state';
const modelLogin = login + '-model';
const modelCode = code + '-model';
const preference = 'remote-ahp.microsoftConfig';
const apiSetting = 'sandboxes.managed.applicationId';
const tenantSetting = 'sandboxes.managed.tenantId';
const urlSetting = 'sandboxes.managed.endpoint';
const foundry = {
    account:'teamfoundry', deployment:'chat-5.1',
    identityResourceId: group.split('/providers/')[0] + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/mi-developer'
};
const delegated = {
    account:foundry.account, deployment:foundry.deployment, authentication:'delegated' as const,
    applicationId:'aaaaaaaa-3333-4666-8777-111111111111'
};

function fixture(t: import('node:test').TestContext, insiders = false, additional = []) {
    const ui = adapter(t, insiders, additional);
    const {config, workspaceConfig, state, secrets, editor, messages, run, choices, inputs} = ui;
    Object.assign(config, {[urlSetting]:endpoint, [apiSetting]:app, [tenantSetting]:tenant});
    Object.assign(workspaceConfig, {'sandboxes.mode':'direct', [urlSetting]:'https://other.test/enterprise',
        [apiSetting]:id, [tenantSetting]:principal, 'sandboxes.aca.workspaceProfile':'untrusted.yaml'});
    const account = {id:'stable',label:'Developer'};
    const profile: Record<string, string | number | typeof foundry | typeof delegated> = {tenant,owner:principal,group,disk:app,repository:repo,region:'westeurope',network:'public',hours:1,cpu:2,memoryGiB:4};
    const session: {
        connected: boolean, scopes: string[], approvals: string[][], calls: string[], progress: string[],
        inputs: import('vscode').InputBoxOptions[], browser: string[], profile: typeof profile,
        cancel?: () => void, registration?: {address: string, connectionToken: string},
        echoPort?: number, key?: string, verifier?: string, details?: string, link?: string,
        autoConfirm?: boolean, blockDelete?: boolean, cancelCheckout?: boolean, decline?: boolean,
        denyPush?: boolean, inspect?: boolean, lost?: boolean, noBrowser?: boolean, rejectCode?: boolean,
        skipCheck?: boolean, switchAccount?: boolean, modelConnected: boolean, modelError?: number,
        expireAtReview?: boolean, silentChecks?: boolean[], checkModel?: (signal:AbortSignal)=>Response|Promise<Response>
    } = {connected:true,modelConnected:false,scopes:[],approvals:[],calls:[],progress:[],inputs:[],browser:[],profile};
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
        if (requested===scope) session.silentChecks?.push(options.silent === true && !options.createIfNone);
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
            if (session.autoConfirm) {
                if (message.includes('Managed Foundry')) session.modelConnected=true;
                else session.connected=true;
            }
            return action;
        }
        if (action==='Back to summary') {session.details=options.detail; return action;}
    };
    editor.window.showWarningMessage = (message, options, action, more) => {
        assert.ok(options.modal);
        session.approvals.push([message,options.detail,action]);
        if (session.inspect && more) {session.inspect=false; return more;}
        if (session.expireAtReview && more) session.modelConnected=false;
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
        if (path==='/foundry') return session.checkModel ? session.checkModel(options.signal) :
            session.modelError ? status(session.modelError) : Response.json({connected:session.modelConnected});
        if (path==='/foundry/login') return Response.json({loginLink:session.link ?? modelLogin});
        if (path==='/foundry/confirm') {
            assert.equal(headers['X-Consent-Code'],modelCode);
            if (!session.rejectCode) {
                delete session.modelError;
                session.modelConnected=true;
            }
            return status(204);
        }
        assert.equal(headers['X-Workspace-Request'],record().recovery.owner.requestId);
        if (path==='/sandboxes') {
            const model=typeof profile.foundry==='object' ? profile.foundry : undefined;
            assert.equal(headers['X-Expected-Foundry'],model && model.account+'/'+model.deployment);
            assert.equal(headers['X-Expected-Foundry-Identity'],model && ('applicationId' in model ?
                'delegated/'+model.applicationId : model.identityResourceId));
            return Response.json({id},{status:201});
        }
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
        assert.doesNotMatch(printed,/synthetic-|private-state|one-time-confirmation|private-prompt|private-gateway-error/);
        if (session.key) assert.ok(!printed.includes(session.key));
    });
    async function manage(...indexes: number[]) {choices.push(...indexes); await run('sandboxes');}
    async function create(...answers) {inputs.push('managed-test',...answers); await manage(0);}
    return {...ui,session,record,manage,create};
}

for (const insiders of [false,true]) for (const cli of [false,true]) {
    for (const plan of [foundry,delegated]) test('Managed Foundry '+(plan===delegated?'delegated':'identity')+
        ' registration and reconnect in '+(insiders?'Insiders':'Marketplace')+' using '+(cli?'CLI':'Microsoft'),async t=>{
        const az=cli && mockCli(t,scope);
        const {session,config,workspaceConfig,create,record,secrets,run,reload,manage,messages}=fixture(t,insiders);
        if (cli) await run('useAzureCli');
        config['sandboxes.aca.foundryAccount']='directdefaults';
        workspaceConfig['sandboxes.aca.foundryAccount']='workspace';
        session.profile.foundry=plan;
        session.inspect=true;
        if (plan===delegated) {
            session.connected=false;
            await create(code,modelCode);
            assert.deepEqual(session.browser,[login,modelLogin]);
            const consent=session.approvals.filter(a=>a[2].startsWith('Connect Managed '));
            assert.deepEqual(consent.map(a=>a[2]),['Connect Managed Git','Connect Managed Foundry']);
            assert.match(consent[1][1],/Credential Manager.*Foundry access as you.*billable/);
            assert.match(session.approvals.at(-1)[1],/Copilot CLI.*teamfoundry.*chat-5\.1.*delegated developer identity.*billable.*Git access is revoked/);
            assert.ok(session.details.includes(delegated.applicationId));
            assert.deepEqual(session.calls.slice(0,14),['GET /profile','GET /git','POST /git/login','GET /git',
                'POST /git/confirm','GET /git','GET /foundry','POST /foundry/login','GET /foundry','POST /foundry/confirm',
                'GET /foundry','GET /profile','GET /git','GET /foundry']);
            assert.equal(session.calls[14],'POST /sandboxes');
        } else {
            await create();
            assert.match(session.approvals.at(-1)[1],/Copilot CLI.*teamfoundry.*chat-5\.1.*mi-developer.*billable.*Git access is revoked/);
            assert.ok(session.details.includes(foundry.identityResourceId));
            assert.ok(!session.calls.some(x=>x.includes('/foundry')));
        }
        assert.deepEqual(record().recovery.owner.profile.foundry,plan);
        assert.equal(record().host.foundryAccount,foundry.account);
        assert.deepEqual(record().host.foundryModel,{deployment:foundry.deployment});
        assert.equal(secrets.size,1);
        session.key=secrets.get(record().savedKey);
        let registrations=0, source, forwarded=0;
        await mockAgents(t,session,insiders,(message:string)=>{
            const {id,method,params}=JSON.parse(message);
            if (method==='ping') return message;
            if (method==='dispatchAction') {
                const action=params.action;
                if (action.type==='chat/turnStarted') {
                    forwarded++;
                    return message;
                }
                assert.equal(action.type,'root/modelSourceRegisterRequested');
                assert.equal(action.provider,'copilotcli');
                assert.equal(action.registration.definition.requiresCredential,false);
                const [model]=action.registration.definition.models;
                assert.equal(model.id,foundry.deployment);
                assert.deepEqual(model.endpoint,{
                    type:'openai',wireApi:'responses',baseUrl:'https://teamfoundry.services.ai.azure.com/openai/v1'
                });
                assert.doesNotMatch(message,/synthetic-|mi-developer|directdefaults|workspace/);
                assert.ok(!message.includes(delegated.applicationId));
                source={...action,id:action.modelSourceId};
                registrations++;
                return;
            }
            const result = method==='initialize' ? {protocolVersion:'1.2.0'} : {state:{
                modelSources:source?[source]:[],agents:[{provider:'copilotcli',models:[{id:'modelsource~123a/'+foundry.deployment}]}]
            }};
            return JSON.stringify({jsonrpc:'2.0',id,result});
        });
        session.modelConnected=false;
        const beforeRevoke=session.calls.length;
        await manage(3,1,2);
        assert.deepEqual(session.calls.slice(beforeRevoke),['GET /profile','POST '+sandbox+'/git/close']);
        assert.match(messages.at(-1),/Git access revoked.*Foundry access remains enabled/);
        let calls=session.calls.length;
        const approvals=session.approvals.length;
        const browsers=session.browser.length;
        session.silentChecks=[];
        session.connected=false;
        for (let n=1;n<=2;n++) {
            session.profile.foundry={...foundry,account:'changed'};
            reload();
            await run('connect');
            assert.equal(registrations,n);
            const {address,connectionToken}=session.registration;
            async function open() {
                const socket=new WebSocket(address+'/?tkn='+connectionToken);
                await once(socket,'open');
                await echo(socket,JSON.stringify({jsonrpc:'2.0',id:n,method:'ping'}));
                return socket;
            }
            async function echo(socket, frame: string) {
                const response=once(socket,'message',{signal:AbortSignal.timeout(5000)});
                socket.send(frame);
                assert.equal((await response)[0].toString(),frame);
            }
            const socket=await open();
            assert.equal(session.calls.length,calls); // No enrollment or status on reconnect or ping.
            session.profile.foundry=plan;
            let reads=0;
            session.checkModel=()=>++reads===1 ? new Response('private-gateway-error',{status:502}) : Response.json({connected:true});
            const turn=JSON.stringify({jsonrpc:'2.0',method:'dispatchAction',params:{channel:'ahp-chat://fixture',
                clientSeq:n,action:{type:'chat/turnStarted',turnId:'turn-'+n,message:{text:'private-prompt'}}}});
            await echo(socket,turn);
            assert.equal(forwarded,n);
            const expected=plan===delegated ? ['GET /profile','GET /foundry','GET /foundry'] : [];
            assert.deepEqual(session.calls.slice(calls),expected);
            calls=session.calls.length;
            delete session.checkModel;
            if (plan===delegated && n===2) {
                async function blocked(connection, expect:string[]) {
                    const close=once(connection,'close',{signal:AbortSignal.timeout(5000)});
                    connection.send(turn);
                    await close;
                    assert.equal(forwarded,n);
                    assert.match(messages.at(-1),/Connect Managed Foundry/);
                    assert.deepEqual(session.calls.slice(calls),expect);
                    calls=session.calls.length;
                }
                session.profile.foundry={...delegated,applicationId:id};
                await blocked(socket,['GET /profile']);
                session.profile.foundry=plan;
                for (const [key,value] of [[urlSetting,'https://other.test/enterprise'],[apiSetting,id],[tenantSetting,principal]]) {
                    const original=config[key];
                    config[key]=value;
                    await blocked(await open(),[]);
                    config[key]=original;
                }
                const changed=await open();
                if (cli) az.account.user.name='different@example.org';
                else session.switchAccount=true;
                await blocked(changed,[]);
                if (cli) az.account.user.name='Dev@example.org';
                else session.switchAccount=false;
                session.checkModel=()=>{
                    config[apiSetting]=id;
                    return Response.json({connected:true});
                };
                await blocked(await open(),['GET /profile','GET /foundry']);
                delete session.checkModel;
                config[apiSetting]=app;
                session.modelError=403;
                await blocked(await open(),['GET /profile','GET /foundry']);
                delete session.modelError;
                const pending=await open();
                let started!: (signal:AbortSignal) => void;
                const waiting=new Promise<AbortSignal>(resolve=>{started=resolve;});
                session.checkModel=signal=>new Promise((_,reject)=>{
                    started(signal);
                    signal.addEventListener('abort',()=>reject(Error('private-gateway-error')),{once:true});
                });
                pending.send(turn);
                const checking=await waiting;
                await run('disconnect');
                assert.equal(checking.aborted,true);
                assert.equal(forwarded,n);
                assert.deepEqual(session.calls.slice(calls),['GET /profile','GET /foundry']);
                calls=session.calls.length;
                delete session.checkModel;
                break;
            }
            socket.close();
            await once(socket,'close');
            await run('disconnect');
        }
        assert.equal(session.calls.length,calls);
        assert.equal(session.approvals.length,approvals);
        assert.equal(session.browser.length,browsers);
        if (plan===delegated && !cli) assert.ok(session.silentChecks.length>0 && session.silentChecks.every(Boolean));
        assert.equal(session.inputs.length,plan===delegated?3:1);
        assert.deepEqual([...new Set(cli ? az.scopes : session.scopes)], [ingress,scope]);
        session.profile.foundry=plan;
        await manage(3,2);
        assert.deepEqual(session.calls.slice(calls),['GET /profile','DELETE '+sandbox]);
        assert.equal(secrets.size,0);
    });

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
        await manage(3,1,0);
        assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/read');
        session.connected=false;
        await manage(3,1,2);
        assert.equal(session.calls.at(-1),'POST '+sandbox+'/git/close');
        config['sandboxes.mode']='direct';
        await manage(1,2);
        assert.equal(session.calls.at(-1),'DELETE '+sandbox);
        assert.equal(record(),undefined);
        assert.equal(secrets.size,0);
    });
}

test('a rejected Managed Foundry profile never provisions, registers a model or falls back to Direct',async t=>{
    const {session,record,create,secrets}=fixture(t);
    session.profile.foundry=foundry;
    session.decline=true;
    await create();
    assert.equal(session.approvals.length,1);
    assert.match(session.approvals[0][1],/Copilot CLI.*teamfoundry/);
    session.profile.foundry={...foundry,identityResourceId:foundry.identityResourceId.replace('/group/','/other/')};
    session.decline=false;
    await create();
    assert.equal(session.approvals.length,1);
    assert.deepEqual(session.calls,['GET /profile','GET /git','GET /profile']);
    assert.equal(session.registration,undefined);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
});

test('An existing Managed gateway is retained and only trusted user settings choose a mode or token recipient',async t=>{
    const {config,workspaceConfig,editor,run,create,manage,session,messages}=fixture(t);
    workspaceConfig['sandboxes.enterprise.endpoint']='https://other.test/enterprise';
    const pick=editor.window.showQuickPick;
    let items;
    editor.window.showQuickPick=options=>{items=options;};
    await manage();
    assert.deepEqual(items.map(item=>item.label),['Create Managed Sandbox...', 'Connect Managed Git...', 'Connect Managed Foundry...', 'Configure Sandbox Defaults...']);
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

for (const insiders of [false,true]) {
    const edition=insiders?'Insiders':'Marketplace';
    test(edition+' keeps delegated Foundry sign-in independent of Git, checkout and billing',async t=>{
        const {session,manage,messages,record,secrets,inputs}=fixture(t,insiders);
        session.connected=false;
        await manage(2);
        assert.match(messages.at(-1),/no Foundry model/);
        session.profile.foundry=foundry;
        await manage(2);
        assert.match(messages.at(-1),/managed identity/);
        assert.deepEqual(session.calls,['GET /profile','GET /profile']);
        session.profile.foundry=delegated;
        session.autoConfirm=true;
        await manage(1);
        assert.deepEqual(session.browser,[login]);
        assert.ok(!session.modelConnected);
        session.calls.length=0;
        session.connected=false;
        await manage(2);
        assert.deepEqual(session.browser,[login,modelLogin]);
        assert.deepEqual(session.calls,['GET /profile','GET /foundry','POST /foundry/login','GET /foundry']);
        assert.match(messages.at(-1),/Managed Foundry connected/);
        assert.equal(session.connected,false);
        session.autoConfirm=false;
        for (const status of [403,502]) {
            session.modelError=status;
            inputs.push(modelCode);
            session.calls.length=0;
            await manage(2);
            assert.deepEqual(session.calls,['GET /profile','GET /foundry','POST /foundry/login','GET /foundry',
                'POST /foundry/confirm','GET /foundry']);
            assert.match(messages.at(-1),/Managed Foundry connected/);
            assert.equal(session.inputs.at(-1).password,true);
        }
        assert.equal(record(),undefined);
        assert.equal(secrets.size,0);
    });

    test(edition+' blocks creation when Foundry is denied, unverified or expires during review',async t=>{
        const {session,create,record,secrets,messages}=fixture(t,insiders);
        session.profile.foundry=delegated;
        session.decline=true;
        await create();
        assert.deepEqual(session.calls,['GET /profile','GET /git','GET /foundry']);
        session.decline=false;
        session.link='https://other.test/login?data=private-state';
        await create();
        assert.deepEqual(session.browser,[]);
        delete session.link;
        session.rejectCode=true;
        await create(modelCode);
        assert.equal(session.calls.at(-1),'GET /foundry');
        session.modelError=403;
        await create();
        assert.match(messages.at(-1),/Connect Managed Foundry/);
        assert.deepEqual(session.browser,[modelLogin]);
        delete session.modelError;
        session.modelConnected=true;
        session.expireAtReview=true;
        await create();
        assert.deepEqual(session.calls.slice(-3),['GET /profile','GET /git','GET /foundry']);
        assert.equal(record(),undefined);
        assert.equal(secrets.size,0);
        assert.ok(!session.calls.some(call=>call.endsWith('/sandboxes') || call.startsWith('POST /git')));
    });
}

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
    await manage(3,1,1);
    session.decline=false;
    await manage(3,1,9);
    config[apiSetting]=id;
    await manage(3,1);
    assert.match(messages.at(-1),/Git access unconfirmed/);
    config[apiSetting]=app;
    config[urlSetting]='https://other.test/enterprise';
    await manage(3,2);
    assert.ok(record().host);
    config[urlSetting]=endpoint;
    session.switchAccount=true;
    await manage(3,1,0);
    assert.equal(session.calls.length,count);
    assert.deepEqual(inputs,[]);
    session.switchAccount=false;
    session.denyPush=true;
    await manage(3,1,1);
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
    await manage(3,0);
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
test('Git actions follow the saved provider and its native recovery data',async t=>{
    const recovery={workspace:'example'};
    const operations=[];
    const other={
        mode:'managed',id:'example',label:'Example',createDescription:'Example workspace',
        git:{linkDescription:'Example credentials', supports:r=>r.workspace==='example'},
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
    const {session,inputs,record,config,secrets,manage:pick,run}=fixture(t,false,[other]);
    await pick(4);
    inputs.push('custom');
    await pick(3);
    assert.equal(record().provider,other.id);
    assert.equal(secrets.get(record().savedKey),'example-key');
    config['sandboxes.mode']='direct';
    config['sandboxes.allowDirect']=false;
    record().recovery.workspace='empty';
    await run('managedGit');
    assert.deepEqual(operations,['link','prepare']);
    record().recovery.workspace='example';
    await pick(0,1);
    await pick(0,2);
    assert.deepEqual(operations,['link','prepare',['access','custom',recovery,true],['remove',recovery]]);
    assert.deepEqual(session.scopes,[]);
    assert.deepEqual(session.calls,[]);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
});

for (const conflict of [{id:'managed'}, {id:'aca'}, {id:'enterprise'}, {id:'legacy'},
    {id:'test'}, {id:'new',aliases:['test']}, {id:'new',aliases:['legacy']}]) {
    test('reject conflicting sandbox provider ' + JSON.stringify(conflict), t => {
        const provider = {id:'test',mode:'managed',aliases:['legacy']};
        assert.throws(() => adapter(t,false,[provider,conflict]), /duplicate sandbox provider/);
    });
}

for (const insiders of [false,true]) test('empty workspace connects twice with no Git or Azure in ' +
    (insiders ? 'Insiders' : 'Marketplace'), {timeout:15000}, async t => {
    const { ManagedProvisioner } = require('../../../packages/sandboxes/dist/index.js');
    const server = new WebSocketServer({host:'127.0.0.1',port:0});
    t.after(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
    await once(server,'listening');
    const url = 'ws://127.0.0.1:' + server.address().port + '/agent';
    let verifier = '', upgrades = 0, loads = 0, owner = 'alice';
    const events: string[] = [];
    server.on('connection',(socket,req) => {
        const request = new URL(req.url,url);
        const key = request.searchParams.get('tkn') ?? '';
        if (request.pathname !== '/agent' || req.headers.authorization ||
            createHash('sha256').update(key).digest('hex') !== verifier) return socket.terminate();
        upgrades++;
        socket.on('message', bytes => {
            const {method,id} = JSON.parse(bytes.toString());
            const result = method === 'initialize' ? {protocolVersion:'1.2.0'} : {};
            socket.send(JSON.stringify({jsonrpc:'2.0',id,result}));
        });
    });
    const client = new ManagedProvisioner({
        gateway: {
            target:'local-queue',
            async profile() { return {owner, template:'empty'}; },
            async verify(record) {
                assert.equal(record.target,this.target);
                assert.equal(record.profile.owner,owner);
                assert.equal(record.profile.template,'empty');
                events.push('verify');
                return record.profile;
            }
        },
        checkoutPlan(profile) {
            assert.equal(profile.template,'empty');
            return {kind:'none'};
        },
        sandbox: {
            async create(request) {
                assert.equal(record().recovery.requestId,request.requestId);
                assert.equal(record().recovery.id,undefined);
                events.push('create');
                return 'local-box';
            },
            async waitUntilRunning() {
                assert.equal(record().recovery.id,'local-box');
                events.push('ready');
            },
            async start(_,digest) {
                verifier = digest;
                events.push('start');
                return {target:url,auth:'token'};
            },
            async remove(saved) {
                assert.equal(saved.id,'local-box');
                events.push('remove');
            }
        }
    });
    const other = {
        id:'empty-workspace-fixture', label:'Local queue', mode:'managed', createDescription:'Empty workspace',
        hasSettings:()=>true,
        load() {
            loads++;
            return {
                async prepare(signal) {
                    const profile = await client.profile(signal);
                    return {
                        summary:'Empty workspace', detail:'Local queue', approve:'Create empty workspace',
                        create: hooks => client.provision(profile, {
                            ...hooks, checkpoint: r => hooks.checkpoint(r,'Empty workspace')
                        })
                    };
                },
                remove: (saved,signal) => client.remove(saved,signal)
            };
        }
    };
    const providers = [other];
    const {editor,session,record,config,inputs,secrets,manage,run,reload,messages,state,choices} = fixture(t,insiders,providers);
    captureLauncher(t,session,insiders);
    const menus: string[][] = [];
    const pick = editor.window.showQuickPick;
    editor.window.showQuickPick = (items,options) => {
        menus.push(items.map(x=>typeof x==='string' ? x : x.label+' '+(x.description ?? '')));
        return pick(items,options);
    };
    inputs.push('blank');
    await manage(3);
    assert.match(menus[0][0],/Azure Container Apps/);
    assert.match(menus[0][3],/Local queue/);
    assert.equal(menus[0].filter(x=>x.includes('Connect Managed Git')).length,1);
    assert.equal(record().provider,other.id);
    const key = secrets.get(record().savedKey);
    assert.equal(createHash('sha256').update(key).digest('hex'),verifier);
    assert.ok(!JSON.stringify([...state]).includes(key));
    assert.deepEqual(events,['verify','create','ready','start']);
    await run('managedGit');
    assert.match(messages.at(-1),/with Git access/);
    async function exchange() {
        const {address,connectionToken} = session.registration;
        const socket = new WebSocket(address+'/?tkn='+connectionToken);
        await once(socket,'open');
        for (const [id,method] of ['initialize','ping'].entries()) {
            const response = once(socket,'message',{signal:AbortSignal.timeout(3000)});
            socket.send(JSON.stringify({jsonrpc:'2.0',id,method,params: method==='initialize' ? {protocolVersions:['1.2.0']} : {}}));
            const reply = JSON.parse((await response)[0].toString());
            assert.equal(reply.id,id);
            if (!id) assert.equal(reply.result.protocolVersion,'1.2.0');
        }
        socket.close();
        await once(socket,'close');
        await run('disconnect');
    }
    await manage(4,0);
    assert.deepEqual(menus.at(-1),['Connect','Delete Sandbox...']);
    await exchange();
    config['sandboxes.mode']='direct';
    config['sandboxes.allowDirect']=false;
    providers.pop();
    reload();
    await manage(0);
    assert.match(messages.at(-1),/provider unavailable/);
    choices.push(99); // Dismiss the picker without entering a new URL.
    await run('connect');
    assert.ok(!menus.at(-1).some(item => item.startsWith('blank ')));
    assert.equal(upgrades,1);
    assert.equal(secrets.get(record().savedKey),key);
    providers.push(other);
    reload();
    await run('connect');
    await exchange();
    assert.equal(upgrades,2);
    assert.equal(loads,1);
    assert.equal(session.inputs.length,1);
    assert.deepEqual(events,['verify','create','ready','start']);
    owner='bob';
    await manage(0,1);
    assert.ok(record().recovery);
    assert.equal(secrets.size,1);
    owner='alice';
    await manage(0,0);
    assert.deepEqual(events,['verify','create','ready','start','verify','remove']);
    assert.equal(record(),undefined);
    assert.equal(secrets.size,0);
    assert.deepEqual(session.scopes,[]);
    assert.deepEqual(session.browser,[]);
    assert.deepEqual(session.calls,[]);
    assert.ok(!session.progress.some(message=>/Git|checkout/i.test(message)));
    // Cancelling the Azure flow must never retry through the available empty provider.
    config['sandboxes.mode']='managed';
    session.connected=false;
    session.decline=true;
    const before=loads;
    inputs.push('denied');
    await manage(0);
    assert.equal(session.calls.at(-1),'GET /git');
    assert.ok(!session.calls.includes('POST /sandboxes'));
    assert.equal(loads,before);
    assert.equal(record(),undefined);
});
