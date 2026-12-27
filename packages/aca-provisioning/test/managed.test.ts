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
const blank = (status: number) => new Response(null, {status});
const bearer = 'fixture-private-bearer';
const signal = new AbortController().signal;

function setup(t: TestContext, plan = profile) {
    const controller = new AbortController();
    const history: ManagedRecovery[] = [];
    const calls: {operation: string, headers: Headers}[] = [];
    const state = {
        plan, connected:true, removed:false, cleared:false, key:'', saved:undefined as Assignment | undefined,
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
