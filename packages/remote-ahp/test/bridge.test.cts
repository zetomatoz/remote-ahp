const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { WebSocket, WebSocketServer } = require('ws');
const { connect, resolveHost } = require('../dist');

const entry = { sandbox_id: 'aaaaaaaa-1111-4111-8111-111111111111', host: 'fix.env.azurecontainerapps.io', ip: '10.1.1.1' };

test('in-memory assignments use the same checks as session maps and never fall back to a file', () => {
    const host = {target:'fix', assignment:entry};
    assert.equal(resolveHost(host).network,'private');
    const published = {sandbox_id:entry.sandbox_id,network:'public',host:'demo.eastus2.adcproxy.io'};
    assert.equal(resolveHost({...host,assignment:published}).network,'public');
    assert.throws(()=>resolveHost({...host,target:'wss://example.org'}));
    assert.throws(()=>resolveHost({...host,sessionsFile:'map'}));
    for(const assignment of [null,{...published,ip:entry.ip},{...entry,host:published.host},{...entry,ip:'8.8.8.8'}])
        assert.throws(()=>resolveHost({...host,assignment}));
});

test('validate every entry before accessing secrets, reject ambiguous maps', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'map-'));
    t.after(() => rmSync(dir, { recursive: true }));
    const sessionsFile = join(dir, 'sessions.json');
    const host = { target: 'fix', sessionsFile };
    const json = JSON.stringify(entry);
    writeFileSync(sessionsFile, JSON.stringify({ fix: entry }));
    assert.equal(resolveHost(host).ip, entry.ip);
    let credentials = 0;
    for (const map of [
        "null", "{}", "[]", "{",
        `{"fix":${json},"fix":${json}}`,
        `{"fix":${json},"other":${json}}`,
        ...['8.8.8.8', '10.0.0.01', undefined].map(ip => JSON.stringify({ fix: { ...entry, ip } })),
        JSON.stringify({ fix: { ...entry, host: 'a.azurecontainerapps.io.attacker.org' } }),
        JSON.stringify({ fix: { ...entry, network: 'public' } })
    ]) {
        writeFileSync(sessionsFile, map);
        await assert.rejects(connect(host, { credential: () => credentials++ }));
    }
    assert.equal(credentials, 0);
});

test('direct route rejects unsafe options and pins localhost', () => {
    for (const target of ['ws://host.org','wss://a@b','wss://host/?key','wss://host#fragment','ftp://localhost'])
        assert.throws(() => resolveHost({ target }));
    assert.throws(() => resolveHost({ target: 'wss://host', sessionsFile: 'file' }));
    assert.equal(resolveHost({ target: 'ws://localhost:8080' }).url, 'ws://127.0.0.1:8080/');
});

async function echo(t: import('node:test').TestContext) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const requests = [];
    server.on('connection', (ws, request) => {
        requests.push(request);
        ws.on('message', data => ws.send(data.toString()));
    });
    t.after(() => { for (const ws of server.clients) ws.terminate(); server.close(); });
    return { server, requests, target: 'ws://127.0.0.1:' + server.address().port + '/agent' };
}
const message = '{ "jsonrpc": "2.0", "method":"initialize", "unknown":123456789123456789 }';
async function exchange(url: string) {
    const client = new WebSocket(url);
    await once(client, 'open');
    client.send(message);
    const [response, binary] = await once(client, 'message');
    assert.equal(binary, false);
    assert.equal(response.toString(), message);
    return client;
}

for (const auth of ['none','token','bearer']) test('relay ' + auth, { timeout: 8000 }, async t => {
    const { requests, server, target } = await echo(t);
    let calls = 0;
    const bridge = await connect({ target, auth }, {
        credential: async () => { calls++; return 'key+a&b'; },
        accessToken: async () => assert.fail('Unexpected Azure access')
    });
    t.after(bridge.close);
    const wrong = new WebSocket(bridge.url + 'x');
    assert.match((await once(wrong, 'error'))[0].message, /403/);
    assert.equal(requests.length, 0);
    const first = await exchange(bridge.url);
    const second = await exchange(bridge.url);
    assert.equal(requests.length, 2);
    assert.equal(calls, auth === 'none' ? 0 : 1);
    assert.equal(requests[0].url, auth === 'token' ? '/agent?tkn=key%2Ba%26b' : '/agent');
    assert.equal(requests[0].headers.authorization, auth === 'bearer' ? 'Bearer key+a&b' : undefined);
    const [remote] = server.clients;
    remote.close(1001, 'private detail');
    const [code, reason] = await once(first, 'close');
    assert.equal(code, 1001);
    assert.equal(reason.length, 0);
    second.send('{"jsonrpc":"1.0"}');
    await once(second, 'close');
    bridge.close();
    await bridge.closed;
});

test('CLI uses a private pipe and terminates live connections', { timeout: 8000 }, async t => {
    const { target } = await echo(t);
    const child = spawn(process.execPath, [require.resolve('../dist/cli'), 'connect', target, '--auth', 'token', '--stdio']);
    t.after(() => child.kill());
    let errors = '';
    child.stderr.on('data', data => errors += data);
    child.stdin.end('test-secret\n');
    const { url } = JSON.parse((await once(child.stdout, 'data'))[0]);
    const client = await exchange(url);
    const closed = once(client, 'close');
    const exit = once(child, 'exit');
    child.kill();
    await Promise.all([closed, exit]);
    assert.doesNotMatch(errors, /test-secret|tkn=|127\.0/);
});

test('private DNS mismatch prevents token acquisition', async t => {
    const dns = require('node:dns/promises');
    t.mock.method(dns, 'lookup', async () => [{address: '10.1.1.2'}]);
    const { upstream } = require('../dist/transport');
    let calls = 0;
    await assert.rejects(upstream({ kind: 'aca', ...entry }, 'secret', async () => { calls++; }, new AbortController().signal));
    assert.equal(calls, 0);
});

test('real ws upgrade options pin the private address and request a fresh bearer', async t => {
    const dns = require('node:dns/promises');
    const https = require('node:https');
    t.mock.method(dns, 'lookup', async () => [{address: entry.ip}]);
    const attempts = [];
    t.mock.method(https, 'request', options => {
        attempts.push(options);
        throw Error('offline');
    });
    const { upstream } = require('../dist/transport');
    let count = 0;
    const accessToken = async () => 'current-' + ++count;
    for (let i = 1; i <= 2; i++) {
        await assert.rejects(upstream({kind:'aca', ...entry}, 'some-key', accessToken, new AbortController().signal));
        const options = attempts.at(-1);
        assert.equal(options.host, entry.host);
        assert.equal(options.path, '/?tkn=some-key');
        assert.equal(options.headers.Authorization, 'Bearer current-' + i);
        let result;
        options.agent.options.lookup(entry.host, {}, (_, address) => result = address);
        assert.equal(result, entry.ip);
    }
});

test('controller shutdown cancels pending identity even if provider ignores abort', async t => {
    const dns = require('node:dns/promises');
    t.mock.method(dns, 'lookup', async () => [{address: entry.ip}]);
    const { upstream } = require('../dist/transport');
    const control = new AbortController();
    const pending = upstream({kind:'aca', ...entry}, 'secret', async () => {
        control.abort();
        return new Promise(() => {});
    }, control.signal);
    await assert.rejects(pending);
});

test('Foundry overrides require a named ACA account and bounded limits', () => {
    const host = {target:'sample',assignment:entry,foundryAccount:'example'};
    const model = {deployment:'dev.model',displayName:'Developer',maxInputTokens:42000,maxOutputTokens:999};
    assert.deepEqual(resolveHost({...host,foundryModel:model}).foundryModel,model);
    assert.throws(() => resolveHost({...host,foundryAccount:undefined,foundryModel:model}));
    for (const change of [{deployment:'../bad'}, {displayName:'bad\nname'}, {maxInputTokens:0}, {maxOutputTokens:2_000_001}]) {
        assert.throws(() => resolveHost({...host,foundryModel:{...model,...change}}));
    }
});

test('Foundry reconnects to its own source and refuses a different account, model or source', async () => {
    const { register } = require('../dist/registration');
    const { EventEmitter } = require('node:events');
    let previous;
    for (const scenario of ['empty', 'same', 'changed', 'foreign','other-model','custom']) {
        const model = scenario === 'custom' || scenario === 'other-model' ?
            { deployment:'dev.model', displayName:'Example', maxOutputTokens:3000, maxInputTokens:8000 } : undefined;
        if (scenario === 'custom') previous = undefined;
        const socket = Object.assign(new EventEmitter(), {readyState: WebSocket.OPEN, resume() {}});
        let action;
        socket.send = text => {
            const {id,method,params} = JSON.parse(text);
            if (method === 'dispatchAction') { action = params.action; return; }
            const state = {
                modelSources: action ? [{...action, id: action.modelSourceId}] :
                    scenario === 'foreign' ? [{id:'other'}] : previous ? [previous] : [],
                agents: [{provider:'copilotcli', models:[{id:'modelsource~abcd/' + (model?.deployment ?? 'gpt-5-nano')}]}]
            };
            const result = method === 'initialize' ? {protocolVersion:'1.2.0'} : {snapshot:{state}};
            queueMicrotask(() => socket.emit('message', Buffer.from(JSON.stringify({jsonrpc:'2.0',id,result})), false));
        };
        const registration = register(socket, scenario === 'changed' ? 'different' : 'example', new AbortController().signal, model);
        if (['changed','foreign','other-model'].includes(scenario)) {
            await assert.rejects(registration);
            assert.equal(action, undefined);
        } else {
            await registration;
            previous = {...action, id: action.modelSourceId};
            assert.equal(action.registration.definition.models[0].endpoint.baseUrl, 'https://example.services.ai.azure.com/openai/v1');
            if (model) {
                const {id,name,maxInputTokens,maxOutputTokens} = action.registration.definition.models[0];
                assert.deepEqual({deployment:id,displayName:name,maxInputTokens,maxOutputTokens},model);
            }
        }
    }
});

test('public ACA explicitly selects a regional port and never relaxes a private entry', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'public-'));
    t.after(() => rmSync(dir, { recursive: true }));
    const sessionsFile = join(dir, 'sessions.json');
    const host = { target: 'demo', sessionsFile };
    const demo = { sandbox_id:entry.sandbox_id, host:'demo.eastus2.adcproxy.io', network:'public' };
    const west = { ...demo, host:'demo.westeurope.adcproxy.io' };
    assert.equal(resolveHost({target:'west', assignment:west}).host, west.host);
    for (const wrong of [{...demo,host:'demo.west-europe.adcproxy.io'}, {...demo, network:undefined}, {...demo, network:'private'}, {...demo, ip:'10.0.0.1'},
        {...demo, host:'eastus2.adcproxy.io'}, {...demo, host:'a.b.eastus2.adcproxy.io'},
        {...demo, host:'demo.eastus2.adcproxy.io.evil.com'}, {...demo,host:entry.host}]) {
        writeFileSync(sessionsFile, JSON.stringify({demo:wrong}));
        assert.throws(() => resolveHost(host));
    }
    writeFileSync(sessionsFile, JSON.stringify({demo}));
    const dest = resolveHost(host);
    assert.equal(dest.network, 'public');
    let request;
    t.mock.method(require('node:https'), 'request', options => {
        request = options;
        throw Error('offline');
    });
    const { upstream } = require('../dist/transport');
    await assert.rejects(upstream(dest,'example',async () => 'scoped',new AbortController().signal));
    assert.equal(request.host, demo.host);
    assert.equal(request.headers.Authorization,'Bearer scoped');
    assert.equal(request.path,'/?tkn=example');
});

test('invalid model registration responses never replace a source or leak data', async () => {
    const { register } = require('../dist/registration');
    const { EventEmitter } = require('node:events');
    for (const fault of ['binary','invalid','version','malformed','error','null','array','snapshot','sources','closed','cancel']) {
        const socket = Object.assign(new EventEmitter(), {readyState: WebSocket.OPEN, resume() {}});
        const control = new AbortController();
        let writes = 0;
        socket.send = data => {
            const {method,id} = JSON.parse(data);
            if (method === 'dispatchAction') writes++;
            queueMicrotask(() => {
                if (fault === 'closed') return socket.emit('close');
                if (fault === 'cancel') return control.abort();
                const result = method === 'initialize' ? {protocolVersion:fault === 'version'?'0':'1.2.0'} :
                    fault === 'snapshot' ? {snapshot:{state:[]}} : {state:{modelSources:'invalid'}};
                const reply: Record<string, unknown> = {jsonrpc:fault === 'invalid'?'1.0':'2.0', id, result};
                if (fault === 'error') reply.error = {message:'private'};
                if (fault === 'null') reply.result = null;
                if (fault === 'array') reply.result = [];
                socket.emit('message',Buffer.from(fault === 'malformed'?'private':JSON.stringify(reply)),fault === 'binary');
            });
        };
        await assert.rejects(register(socket, 'example', control.signal), e=>!e.message.includes('private'));
        assert.equal(writes,0);
        assert.equal(socket.listenerCount('message'),0);
    }
});

test('loss of the model contributor stops its listener', {timeout:5000}, async t => {
    const dir = mkdtempSync(join(tmpdir(),'source-'));
    t.after(() => rmSync(dir,{recursive:true,force:true}));
    const sessionsFile = join(dir,'sessions.json');
    writeFileSync(sessionsFile,JSON.stringify({demo:entry}));
    const host = {target:'demo',sessionsFile,foundryAccount:'testaccount'};
    const credential = async () => 'a'.repeat(64);
    await assert.rejects(connect(host,{credential}));
    const {EventEmitter} = require('node:events');
    const contributor = new EventEmitter();
    const events = [];
    t.mock.method(require('../dist/transport'),'upstream',async () => contributor);
    t.mock.method(require('../dist/registration'),'register',async (ws, account) => {
        assert.equal(ws,contributor);
        assert.equal(account,'testaccount');
    });
    const bridge = await connect(host,{credential,accessToken:async ()=>'bearer',log:e=>events.push(e)});
    t.after(bridge.close);
    contributor.emit('close');
    await bridge.closed;
    assert.deepEqual(events,['registration lost']);
});

test('a late model list and unrelated notifications are handled without replacing sources', {timeout:3000}, async () => {
    const {register} = require('../dist/registration');
    const {EventEmitter} = require('node:events');
    for (const conflict of [true,false]) {
        let source, polls = 0;
        const socket = Object.assign(new EventEmitter(),{readyState:WebSocket.OPEN,resume(){}});
        socket.send = message => {
            const {method,id,params} = JSON.parse(message);
            if (method === 'dispatchAction') {
                source = {...params.action,id:params.action.modelSourceId};
                return;
            }
            let result: {protocolVersion?: string, modelSources?: unknown[], agents?: {provider: string, models?: {id: string}[]}[]} = method === 'initialize' ? {protocolVersion:'1.2.0'} : {};
            if (source) {
                polls++;
                result.modelSources = conflict ? [source,{id:'other'}] : [source];
                result.agents = [{provider:'copilotcli'}];
                if (polls>1) result.agents[0].models = [{id:'modelsource~bb/gpt-5-nano'}];
            }
            socket.emit('message',Buffer.from('{"jsonrpc":"2.0","method":"action"}'),false);
            socket.emit('message',Buffer.from(JSON.stringify({jsonrpc:'2.0',id,result})),false);
        };
        const task = register(socket,'sample',new AbortController().signal);
        if (conflict) await assert.rejects(task);
        else await task;
        assert.equal(polls,conflict ? 1 : 2);
        socket.readyState = WebSocket.CLOSED;
        await assert.rejects(register(socket,'sample',new AbortController().signal));
    }
});

test('renewing bearer is exclusive to authenticated WSS and fails closed before publishing a bridge', async () => {
    let calls = 0;
    const bearerToken = async () => { calls++; return 'bad\nvalue'; };
    const target = 'wss://ahp.corp.example/ahp';
    for (const host of [{target,auth:'none'}, {target,auth:'token'}, {target:'ws://127.0.0.1',auth:'bearer'}])
        await assert.rejects(connect(host,{bearerToken}));
    await assert.rejects(connect({target,auth:'bearer'}, {bearerToken,credential:async()=>''}));
    assert.equal(calls,0);
    await assert.rejects(connect({target,auth:'bearer'}, {bearerToken}));
    assert.equal(calls,1);
    await assert.rejects(connect({target,auth:'bearer'}, {bearerToken:async()=>undefined}));
});

test('a contributing client only registers public, canonical model metadata',async () => {
    const {modelSource} = require('../dist/registration');
    const model = {profileId:'shared',revision:'1',baseUrl:'https://models.example.org/openai/v1',
        wireApi:'responses',modelId:'gpt-5-nano'};
    const source = modelSource(model);
    assert.deepEqual(source.registration.definition.models[0],{id:model.modelId,name:model.modelId,toolCalling:true,
        maxInputTokens:120000,maxOutputTokens:4096,maxContextWindowTokens:124096,
        endpoint:{type:'openai',wireApi:model.wireApi,baseUrl:model.baseUrl}});
    assert.equal(source.registration.definition.requiresCredential,true);
    assert.equal(source.retention,'contributingClient');
    for (const patch of [{apiKey:'forbidden'},{modelId:'a..b'},{wireApi:'completions'},{modelId:'a#'},
        {revision:'x/y'},{profileId:''},
        ...['not a URL','http://api.io/openai/v1','https://test@api.io/openai/v1','https://api.io/openai/v1#data',
            'https://*.api.io/openai/v1','https://api.io:0/openai/v1'].map(baseUrl=>({baseUrl}))])
        assert.throws(()=>modelSource({...model,...patch}));
});

test('exact source registration, helper completion, cancellation, reconnect and re-registration',async () => {
    const {registerModel} = require('../dist/registration');
    const {EventEmitter} = require('node:events');
    for (const mode of ['local','cancel','refused']) {
        const controller = new AbortController();
        const plan = {profileId:'team',revision:'one',baseUrl:'https://api.example.org/openai/v1',wireApi:'responses',modelId:'mini'};
        const socket = Object.assign(new EventEmitter(),{readyState:WebSocket.OPEN,resume(){}});
        await assert.rejects(registerModel(socket,plan,controller.signal),/Missing model authenticator/);
        let source, registrations = 0, authentications = 0;
        socket.send = text => {
            const {id,method,params} = JSON.parse(text);
            assert.notEqual(method,'authenticate');
            if (method==='dispatchAction') {
                registrations++;
                source = {...params.action,id:params.action.modelSourceId};
                assert.equal(source.registration.definition.requiresCredential,true);
                return;
            }
            const result = method==='initialize' ? {protocolVersion:'1.2.0'} : {state:{
                modelSources:source?[source]:[],agents:[{provider:'copilotcli',models:[{id:'modelsource~123a/mini'}]}]
            }};
            queueMicrotask(()=>socket.emit('message',Buffer.from(JSON.stringify({jsonrpc:'2.0',id,result})),false));
        };
        const register = () => registerModel(socket,plan,controller.signal,async signal=>{
            assert.ok(source);
            assert.equal(signal.aborted,false);
            authentications++;
            if (mode==='cancel') controller.abort();
            if (mode==='refused') throw Error();
        });
        if (['refused','cancel'].includes(mode)) { await assert.rejects(register()); continue; }
        await register();
        await register();
        assert.equal(registrations,2);
        assert.equal(authentications,2);
        source.registration.definition.models[0].endpoint.baseUrl = 'https://other.example.org/v1';
        await assert.rejects(register());
        assert.equal(registrations,2);
        controller.abort();
        await assert.rejects(register());
    }
});
