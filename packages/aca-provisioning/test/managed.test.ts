import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { ManagedProvisioner } from '@remote-ahp/sandboxes';
import { azureManagedProviders, ManagedClient, managedTarget, type ManagedProfile, type ManagedRecovery } from '../dist/managed.js';
import { EnterpriseClient, enterpriseTarget } from '../dist/enterprise.js';
import type { Assignment } from '../dist/assignment.js';

const target = managedTarget('https://gateway.example.org/enterprise', randomUUID());
const id = randomUUID(), owner = randomUUID(), tenant = randomUUID();
const profile: ManagedProfile = {
    group: '/subscriptions/' + randomUUID() + '/resourceGroups/rg/providers/Microsoft.App/sandboxGroups/workspaces',
    disk: randomUUID(), owner, tenant, region: 'westeurope', hours: 1, cpu: 2, memoryGiB: 4, network: 'public',
    repository: 'https://dev.azure.com/contoso/Finance/_git/Payments'
};
const base = '/sandboxes/' + id;
const foundry = {
    account:'teamfoundry', deployment:'chat-5.1',
    identityResourceId:profile.group.split('/providers/')[0] + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/mi-developer'
};
const delegated = {account:foundry.account, deployment:foundry.deployment, authentication:'delegated' as const, applicationId:randomUUID()};
const blank = (status: number) => new Response(null, {status});
const bearer = 'fixture-private-bearer';
const signal = new AbortController().signal;

function setup(t: TestContext, plan = profile) {
    const controller = new AbortController();
    const history: ManagedRecovery[] = [];
    const calls: {operation: string, headers: Headers}[] = [];
    const state = {
        plan, connected:true, inference:false, removed:false, cleared:false, key:'', saved:undefined as Assignment | undefined,
        intercept: (_op: string): Response | undefined => undefined
    };
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        assert.ok(url.startsWith(target.endpoint + '/'));
        assert.equal(init.body, undefined);
        assert.equal(init.credentials, 'omit');
        assert.equal(init.cache, 'no-store');
        assert.equal(init.redirect, 'error');
        const headers = new Headers(init.headers);
        assert.equal(headers.get('Authorization'), 'Bearer ' + bearer);
        const path = url.slice(target.endpoint.length);
        const op = init.method + ' ' + path;
        calls.push({operation:op, headers});
        const override = state.intercept(op);
        if (override) return override;
        if (op === 'GET /profile') return Response.json(state.plan);
        if (op === 'GET /git') return Response.json({connected:state.connected});
        if (op === 'GET /foundry') return Response.json({connected:state.inference});
        if (op === 'POST /sandboxes') return Response.json({id}, {status:201});
        if (op === 'GET /requests/' + history[0]?.requestId) return Response.json({id});
        if (op === 'DELETE ' + base) { state.removed = true; return blank(204); }
        if (op === 'GET ' + base) return state.removed ? blank(410) : Response.json({state:'Running'});
        if (op === 'POST ' + base + '/start') return blank(202);
        if (op === 'POST ' + base + '/activate') {
            const suffix = plan.domain ?? plan.region + '.adcproxy.io';
            return Response.json({ports:[{url:'https://' + id + '--8080.' + suffix, port:8080,
                auth:{anonymous:false, entraId:{enabled:true, tenantIds:[tenant], objectIds:[owner]}}}]});
        }
        if (['checkout','git/read','git/write','git/close'].includes(path.slice(base.length+1)) && path.startsWith(base + '/')) {
            return blank(204);
        }
        throw Error('Unreachable URL with sensitive query');
    });
    const client = new ManagedClient(target, async () => bearer);
    const hooks = {
        signal:controller.signal, report() {},
        async checkpoint(record: ManagedRecovery) { history.push(record); },
        async saveKey(assignment: Assignment, key: string) { state.key = key; state.saved = assignment; },
        async rolledBack() { state.cleared = true; }
    };
    return {client, state, controller, history, calls, hooks};
}

for (const plan of [profile, {...profile, network:'private' as const, ip:'10.0.1.8', domain:'demo.westeurope.azurecontainerapps.io'}]) {
    test('managed ' + plan.network + ' checkout closes Git before start, grants and deletion stay owner-bound', async t => {
        const {client, state, history, calls, hooks} = setup(t,plan);
        const confirmed = await client.profile(signal);
        assert.ok(Object.isFrozen(confirmed));
        await client.provision(confirmed,hooks);
        assert.equal(history.length,2);
        assert.equal(history[0].id,undefined);
        assert.equal(history[1].id,id);
        assert.equal(state.saved?.sandbox_id,id);
        if (plan.ip) assert.ok(state.saved && 'ip' in state.saved && state.saved.ip === plan.ip);
        assert.match(state.key,/^[a-f0-9]{64}$/);
        const post = calls.filter(c=>c.operation.startsWith('POST'));
        assert.deepEqual(post.map(c=>c.operation), ['POST /sandboxes',...['git/read','checkout','git/close','start','activate'].map(x=>'POST '+base+'/'+x)]);
        assert.equal(post[4].headers.get('X-Host-Verifier'),createHash('sha256').update(state.key).digest('hex'));
        assert.ok(calls.slice(1).every(c=>c.headers.get('X-Expected-Owner')===owner));
        assert.ok(post.every(c=>c.headers.get('X-Workspace-Request')===history[0].requestId));
        assert.ok(post.every(c=>!c.headers.has('X-Expected-Foundry') && !c.headers.has('X-Expected-Foundry-Identity')));
        assert.ok(!JSON.stringify(calls.map(c=>Object.fromEntries(c.headers))).includes(state.key));
        assert.ok(!JSON.stringify(history).includes(state.key) && !JSON.stringify(history).includes(bearer));
        await client.egress.grant(history[1],'read',signal);
        await client.egress.grant(history[1],'write',signal);
        state.connected=false;
        await assert.rejects(client.egress.grant(history[1],'write',signal),/Connect/);
        await client.egress.grant(history[1],'close',signal);
        await client.remove(history[1],signal);
        assert.ok(state.removed);
    });
}

test('Managed inference is pinned to the reviewed owner, account, deployment and egress identity', async t=>{
    const {client,state,history,calls,hooks} = setup(t,{...profile,foundry});
    const approved = await client.profile(signal);
    assert.deepEqual(approved.foundry,foundry);
    assert.ok(Object.isFrozen(approved.foundry));
    await client.provision(approved,hooks);
    assert.deepEqual(history.map(r=>r.profile.foundry),[foundry,foundry]);
    for (const {operation,headers} of calls) {
        const create = operation === 'POST /sandboxes';
        assert.equal(headers.get('X-Expected-Foundry'),create ? 'teamfoundry/chat-5.1' : null);
        assert.equal(headers.get('X-Expected-Foundry-Identity'),create ? foundry.identityResourceId : null);
    }
    // Recovery must be checked even after a restart, without any in-memory pinned profile.
    const saved = JSON.parse(JSON.stringify(history[1]));
    const afterRestart = () => new ManagedClient(target,async () => bearer);
    calls.length = 0;
    for (const change of [{account:'other'},{deployment:'different'},{identityResourceId:foundry.identityResourceId+'2'}]) {
        state.plan = {...profile,foundry:{...foundry,...change}};
        await assert.rejects(client.provision(approved,hooks));
        await assert.rejects(afterRestart().egress.grant(saved,'read',signal));
    }
    state.plan = profile;
    await assert.rejects(afterRestart().egress.grant(saved,'write',signal));
    assert.ok(calls.every(c=>c.operation==='GET /profile'));
    state.plan = {...profile,foundry};
    await afterRestart().remove(saved,signal);
    assert.ok(state.removed);
});

test('delegated inference pins a distinct application and checks both consents before creating',async t=>{
    const {client,state,history,calls,hooks} = setup(t,{...profile,foundry:delegated});
    assert.throws(()=>client.inferenceCredentials(state.plan));
    const approved = await client.profile(signal);
    assert.ok(Object.isFrozen(approved.foundry));
    assert.throws(()=>client.inferenceCredentials({...approved,foundry:{...delegated,applicationId:randomUUID()}}));
    await assert.rejects(client.provision(approved,hooks),/model account/);
    state.inference = true;
    state.connected = false;
    await assert.rejects(client.provision(approved,hooks),/Git/);
    assert.equal(history.length,0);
    assert.ok(!calls.some(c=>c.operation.startsWith('POST')));
    state.connected=true;
    calls.length=0;
    await client.provision(approved,hooks);
    assert.deepEqual(calls.slice(0,4).map(c=>c.operation),['GET /profile','GET /git','GET /foundry','POST /sandboxes']);
    for (const {operation,headers} of calls) {
        const create = operation === 'POST /sandboxes';
        assert.equal(headers.get('X-Expected-Owner'),owner);
        assert.equal(headers.get('X-Expected-Foundry'),create ? 'teamfoundry/chat-5.1' : null);
        assert.equal(headers.get('X-Expected-Foundry-Identity'),create ? 'delegated/'+delegated.applicationId : null);
    }
    const saved = JSON.parse(JSON.stringify(history[1]));
    assert.deepEqual(saved.profile.foundry,delegated);
    for (const change of [foundry, {...delegated,applicationId:randomUUID()}, undefined]) {
        state.plan={...profile,foundry:change};
        await assert.rejects(client.provision(approved,hooks));
        await assert.rejects(new ManagedClient(target,async()=>bearer).egress.grant(saved,'write',signal));
    }
    state.plan={...profile,foundry:delegated};
    state.inference=false;
    calls.length=0;
    await client.egress.grant(saved,'write',signal);
    state.connected=false;
    await client.egress.grant(saved,'close',signal);
    await new ManagedClient(target,async()=>bearer).remove(saved,signal);
    assert.ok(state.removed);
    assert.ok(!calls.some(c=>c.operation.includes('/foundry')));
});

test('Foundry browser consent stays owner-bound and cannot use Git or accept backend credentials',async t=>{
    const {client,state,calls}=setup(t,{...profile,foundry:delegated});
    const credentials=client.inferenceCredentials(await client.profile(signal))!;
    const loginLink='https://logic-apis-france.consent.azure-apim.net/login?data=fixture';
    state.intercept=()=>Response.json({loginLink});
    assert.equal(await credentials.login(signal),loginLink);
    state.intercept=()=>Response.json({loginLink:'https://evil.test/login?data=private'});
    await assert.rejects(credentials.login(signal),/trusted Microsoft/);
    state.intercept=()=>blank(204);
    await assert.rejects(credentials.confirm('https://portal.azure.com/?code=example',signal));
    await credentials.confirm('foundry-code',signal);
    assert.equal(calls.at(-1)?.headers.get('X-Consent-Code'),'foundry-code');
    for (const status of [403,502]) {
        state.intercept=()=>new Response('private',{status});
        await assert.rejects(credentials.status(signal),/Foundry connection unverified/);
    }
    for (const body of [{connected:'true'},{connected:true,accessToken:'private'}]) {
        state.intercept=()=>Response.json(body);
        await assert.rejects(credentials.status(signal),/Unexpected/);
    }
    assert.ok(calls.slice(1).every(c=>c.headers.get('X-Expected-Owner')===owner &&
        ['GET /foundry','POST /foundry/login','POST /foundry/confirm'].includes(c.operation)));
});

test('turn preflight checks the original owner, profile and delegated connection with one read-only retry', async t=>{
    const plan={...profile,foundry:delegated};
    const {client,state,calls}=setup(t,plan);
    const record={target,profile:plan,requestId:randomUUID(),id};
    state.inference=true;
    const operations=()=>calls.splice(0).map(c=>c.operation);
    for (const status of [408,502,503,504]) {
        let first=true;
        state.intercept=op=>{
            if (op==='GET /foundry' && first) { first=false; return blank(status); }
        };
        await client.checkInference(record,signal);
        assert.ok(calls.slice(1).every(c=>c.headers.get('X-Expected-Owner')===owner));
        assert.deepEqual(operations(),['GET /profile','GET /foundry','GET /foundry']);
    }
    state.intercept=op=>op==='GET /profile' && calls.length===1 ? blank(503) :
        op==='GET /foundry' ? blank(502) : undefined;
    await assert.rejects(client.checkInference(record,signal));
    assert.deepEqual(operations(),['GET /profile','GET /profile','GET /foundry']);
    for (const denied of [blank(401),blank(403),Response.json({connected:false}),Response.json({connected:'true'})]) {
        state.intercept=op=>op==='GET /foundry' ? denied : undefined;
        await assert.rejects(client.checkInference(record,signal));
        assert.deepEqual(operations(),['GET /profile','GET /foundry']);
    }
    state.intercept=()=>undefined;
    for (const change of [{owner:randomUUID()},{tenant:randomUUID()},{foundry: {...delegated,applicationId:randomUUID()}},
        {foundry:{...delegated,deployment:'other'}},{foundry}]) {
        state.plan={...plan,...change};
        await assert.rejects(new ManagedClient(target,async()=>bearer).checkInference(record,signal));
        assert.deepEqual(operations(),['GET /profile']);
    }
    await assert.rejects(client.checkInference({...record,profile:{...profile,foundry}},signal));
    await assert.rejects(client.checkInference({...record,id:undefined},signal));
    await assert.rejects(client.checkInference({...record,target:{...target,apiId:randomUUID()}},signal));
    assert.deepEqual(operations(),[]);
});

test('an expired status GET can retry once, but a cancelled turn cannot', async t=>{
    const plan={...profile,foundry:delegated};
    const {client,state,calls,controller}=setup(t,plan);
    const record={target,profile:plan,requestId:randomUUID(),id};
    const timeout=new AbortController();
    let attempts=0;
    const original=AbortSignal.timeout;
    t.mock.method(AbortSignal,'timeout',(ms:number)=>ms===30_000 && ++attempts===2 ? timeout.signal : original(ms));
    state.inference=true;
    state.intercept=op=>{
        if (op==='GET /foundry' && !timeout.signal.aborted) { timeout.abort(); throw Error('untrusted'); }
        return undefined;
    };
    await client.checkInference(record,controller.signal);
    assert.deepEqual(calls.splice(0).map(c=>c.operation),['GET /profile','GET /foundry','GET /foundry']);
    state.intercept=op=>{
        if (op==='GET /foundry') {controller.abort(); return blank(502);}
    };
    await assert.rejects(client.checkInference(record,controller.signal),/abort/i);
    assert.deepEqual(calls.map(c=>c.operation),['GET /profile','GET /foundry']);
});

test('Managed inference rejects incomplete or untrusted profiles before checkout or billing', async t=>{
    const {client,state,calls}=setup(t);
    const mi = foundry.identityResourceId;
    for (const value of [null, [], 'other', {}, {...foundry,account:'https://evil.test'},
        {...foundry,account:123}, {...foundry,account:'none'}, {...foundry,deployment:'none'},
        {...foundry,deployment:'bad/model'}, {...foundry,deployment:''},
        {...foundry,identityResourceId:mi.replace('/rg/','/other/')},
        {...foundry,identityResourceId:mi.replace(profile.group.split('/')[2],randomUUID())},
        {...foundry,identityResourceId:mi + '/../../secrets'}, {...foundry,identityResourceId:mi+'?token=a'},
        {...foundry,identityResourceId:mi.replace('ManagedIdentity','App')}, {...foundry,identityResourceId:null},
        {...foundry,bearer:'unexpected'}, {...foundry,endpoint:'https://other.test/'},
        {...delegated,applicationId:undefined}, {...delegated,applicationId:target.apiId.toUpperCase()},
        {...delegated,applicationId:'https://evil.test/'}, {...delegated,authentication:'unknown'},
        {...delegated,authentication:undefined}, {...delegated,identityResourceId:mi}, {...delegated,token:'private'}]) {
        state.plan = {...profile,foundry:value} as ManagedProfile;
        await assert.rejects(client.profile(signal));
    }
    assert.ok(calls.every(c=>c.operation==='GET /profile'));
});

test('a gateway requiring model approval rejects the legacy create without a replay or a host key', async t=>{
    const {state,calls,hooks}=setup(t);
    const legacy = new EnterpriseClient(target,async () => bearer);
    const reviewed = await legacy.profile(signal);
    state.intercept = op=>{
        if (op !== 'POST /sandboxes') return;
        // Operator enabled inference after the final profile read. The gateway now requires both headers.
        state.plan={...profile,foundry};
        const headers=calls.at(-1)!.headers;
        if (!headers.has('X-Expected-Foundry') || !headers.has('X-Expected-Foundry-Identity')) return blank(409);
    };
    await assert.rejects(legacy.provision(reviewed,hooks),/reconcile/);
    assert.deepEqual(calls.filter(c=>c.operation.startsWith('POST')).map(c=>c.operation),['POST /sandboxes']);
    assert.equal(state.saved,undefined);
});

test('only the exact trusted API origin, profile and pinned owner may be reused', async t=>{
    for (const url of ['http://corp.org/enterprise','https://corp.org/enterprise/','https://x@y.org/enterprise',
        'https://corp.org/enterprise?a=x','https://corp.org/enterprise#x','https://127.0.0.1/enterprise']) {
        assert.throws(()=>managedTarget(url,target.apiId),/trusted HTTPS/);
    }
    const {client,state,hooks,calls} = setup(t);
    for (const changes of [{owner:''},{network:'private'},{ip:'10.1.2.3'},{extra:'untrusted'},
        {repository:profile.repository+'?token=bad'},{repository:'https://dev.azure.com/abc/../_git/project'},{cpu:-1}]) {
        state.plan = {...profile,...changes} as ManagedProfile;
        await assert.rejects(client.profile(signal));
    }
    state.plan=profile;
    await client.profile(signal);
    state.plan={...profile, owner:randomUUID()};
    await assert.rejects(client.provision(profile,hooks));
    const record = {target,profile,requestId:randomUUID(),id};
    await assert.rejects(client.remove({...record,target:{...target,apiId:randomUUID()}},signal));
    await assert.rejects(client.egress.grant({...record,id:'../../other'},'read',signal));
    await assert.rejects(client.egress.grant({...record,requestId:'??'},'close',signal));
    assert.ok(calls.every(c=>c.operation==='GET /profile'));
});

test('consent stays on APIM, confirmation is a header, no link or backend text leaks on errors', async t=>{
    const {client,state,calls} = setup(t);
    for (const loginLink of ['https://logic-apis-westeurope.consent.azure-apim.net/login?data=test',
        'https://authorization-manager.consent.azure-apim.net/redirect/apim/contoso/login?data=a%2Fb']) {
        state.intercept=()=>Response.json({loginLink});
        assert.equal(await client.credentials.login(signal),loginLink);
    }
    for (const loginLink of ['https://evil.example/login?data=sensitive','https://logic-apis-france.consent.azure-apim.net/login?data=data&next=evil']) {
        state.intercept=()=>Response.json({loginLink});
        await assert.rejects(client.credentials.login(signal),/trusted Microsoft/);
    }
    state.intercept=()=>blank(204);
    await assert.rejects(client.credentials.confirm('!bad code!',signal));
    await client.credentials.confirm('example-code',signal);
    assert.equal(calls.at(-1)?.headers.get('X-Consent-Code'),'example-code');
    for (const status of [401,403,502]) {
        state.intercept=()=>new Response('sensitive',{status});
        await assert.rejects(client.credentials.status(signal),e=>e instanceof Error && !e.message.includes('sensitive'));
    }
    state.intercept=()=>new Response('x'.repeat(65537));
    await assert.rejects(client.credentials.status(signal),/Invalid managed/);
    state.intercept=()=>{throw Error('sensitive');};
    await assert.rejects(client.credentials.status(signal),/gateway unavailable/);
    await assert.rejects(client.profile(AbortSignal.abort()),/abort/i);
});

test('an uncertain create is reconciled by request UUID without replay', async t=>{
    const {client,state,history,hooks,calls}=setup(t);
    state.intercept=op=>op==='POST /sandboxes'?blank(502):undefined;
    await assert.rejects(client.provision(profile,hooks),/502/);
    assert.equal(history.length,1);
    assert.ok(state.cleared && state.removed);
    assert.equal(calls.filter(c=>c.operation==='POST /sandboxes').length,1);
    assert.equal(calls.at(-3)?.operation,'GET /requests/'+history[0].requestId);
});

test('cancel after checkout attempts revoke and delete under a fresh deadline', async t=>{
    const {client,state,controller,hooks,calls}=setup(t);
    state.intercept=op=>{
        if(op.endsWith('/checkout')) controller.abort();
        return undefined;
    };
    await assert.rejects(client.provision(profile,hooks),/abort/i);
    assert.ok(state.cleared && state.removed && !state.saved);
    assert.ok(calls.some(c=>c.operation.endsWith('/git/close')));
});

test('wrong ingress fails before key storage and failed deletion preserves the journal', async t=>{
    const {client,state,history,hooks}=setup(t);
    state.intercept=op=>op.endsWith('/activate')?Response.json({ports:[{port:8080,auth:{anonymous:true}}]}):
        op.startsWith('DELETE')?blank(403):undefined;
    await assert.rejects(client.provision(profile,hooks),/reconcile/);
    assert.ok(!state.cleared && !state.saved && history[1].id);
    state.intercept=op=>op.startsWith('DELETE')?blank(410):undefined;
    await client.remove(history[1],signal);
});

test('no creation before a verified connection, and expired consent does not block removal',async t=>{
    const {client,state,history,hooks}=setup(t);
    state.connected=false;
    await assert.rejects(client.provision(profile,hooks),/Connect/);
    assert.equal(history.length,0);
    state.connected=true;
    state.intercept=op=>op.endsWith('/checkout')?blank(403):undefined;
    await assert.rejects(client.provision(profile,hooks),/access denied/);
    assert.ok(state.removed && state.cleared);
});

test('custom consent and egress providers can reuse Azure provisioning and owner checks', async t => {
    const {hooks,history,calls,state} = setup(t);
    const azure = azureManagedProviders(target,async () => bearer);
    const grants: string[] = [];
    const client = new ManagedProvisioner({
        ...azure,
        credentials: {
            async status() { return true; },
            async login() { throw Error('Already connected'); },
            async confirm() { throw Error('Already connected'); }
        },
        egress: {async setAccess(record,access) {
            assert.equal(record.profile.owner,owner);
            assert.equal(record.id,id);
            grants.push(access);
        }}
    });
    await client.provision(await client.profile(signal),hooks);
    await client.egress.grant(history[1],'write',signal);
    state.plan = {...profile,owner:randomUUID()};
    await assert.rejects(client.egress.grant(history[1],'write',signal));
    assert.deepEqual(grants,['read','close','write']);
    assert.ok(!calls.some(({operation}) => operation.includes('/git')));
    assert.ok(state.saved);
});

test('the previous entry point and flat operations keep the same APIM wire contract', async t => {
    const {hooks, history, state} = setup(t);
    const client = new EnterpriseClient(enterpriseTarget(target.endpoint,target.apiId),async () => bearer);
    await client.profile(signal);
    assert.equal(await client.gitStatus(signal),true);
    state.intercept = op => op === 'POST /git/login' ?
        Response.json({loginLink:'https://logic-apis-france.consent.azure-apim.net/login?data=fixture'}) :
        op === 'POST /git/confirm' ? blank(204) : undefined;
    assert.match(await client.login(signal),/consent\.azure-apim\.net/);
    await client.confirm('example-code',signal);
    await client.provision(profile,hooks);
    await client.grant(history[1],'close',signal);
    await client.remove(history[1],signal);
});
