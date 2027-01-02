const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { EventEmitter, once } = require('node:events');
const { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { WebSocketServer, WebSocket } = require('../../../packages/remote-ahp/node_modules/ws');
const { loadExtension } = require('./editor.cts');

for (const insiders of [false, true]) {
    const prefix = insiders ? 'remoteAhpInsiders' : 'remoteAhp';
    test(prefix + ' relays directly, requests ACA identity and stops on sign-out', {timeout: 8000},
        t => exerciseExtension(t, prefix, insiders));
}

async function exerciseExtension(t: import('node:test').TestContext, prefix: string, insiders: boolean) {
    const server = new WebSocketServer({host: '127.0.0.1', port: 0});
    await once(server, 'listening');
    server.on('connection', peer => peer.on('message', data => peer.send(data.toString())));
    t.after(() => { for (const s of server.clients) s.terminate(); server.close(); });
    const commands: Record<string, () => Promise<void>> = {};
    const host: {target: string, sessionsFile?: string} = { target: 'ws://127.0.0.1:' + server.address().port };
    const noop = () => {};
    let registration;
    const registrations = [];
    const editor = {
        authentication: {} as Record<string, Function>,
        commands: { registerCommand(id, fn) {
            assert.ok(id.startsWith(prefix + '.'));
            commands[id.split('.')[1]] = fn;
        } },
        chat: insiders ? { registerRemoteAgentHost(entry) {
            assert.ok(!registration);
            registrations.push(entry);
            registration = entry;
            return {dispose() { registration = undefined; }};
        } } : {},
        workspace: { isAgentManaged: insiders, getConfiguration: () => ({ inspect: () => undefined, get: (key, fallback) => key === 'hosts' ? [host] : fallback }) },
        StatusBarAlignment: { Left: 0 },
        window: {
            showInformationMessage: noop as (message: string, options: object, action: string) => string | void,
            showInputBox: undefined as () => Promise<string>,
            createOutputChannel: () => ({info: noop, show: noop}),
            createStatusBarItem: () => ({show: noop, hide: noop}),
            showQuickPick: items => items[0]
        },
        env: { appRoot: tmpdir(), appName: insiders ? 'Code - Insiders' : 'Code' }
    };
    const loader = require('node:module');
    const load = loader._load;
    let providerLoads = 0;
    t.after(() => assert.equal(providerLoads, 0, 'Ordinary connections and imports must not load the ACA provider'));
    t.mock.method(loader, '_load', function(this: unknown, name: string, ...rest) {
        if (name === 'vscode') return editor;
        if (name.startsWith('./sandboxes/') || name.startsWith('@remote-ahp/aca-provisioning')) providerLoads++;
        return load.call(this, name, ...rest);
    });
    let profile;
    const children = [];
    t.mock.method(require('node:child_process'), 'spawn', (exe, args) => {
        children.push(args[0]);
        profile = args[2];
        const dir = profile;
        t.after(() => rmSync(dir, {recursive:true,force:true}));
        const proc = Object.assign(new EventEmitter(), { unref: noop });
        queueMicrotask(() => proc.emit('spawn'));
        return proc;
    });
    const secrets = new Map();
    const state = new Map();
    function endpoint() {
        if (insiders) {
            assert.equal(children.length, 0);
            assert.ok(registration);
            assert.match(registration.address, /^ws:\/\/127\.0\.0\.1:\d+$/);
            assert.ok(/^[a-f0-9]{64}$/.test(registration.connectionToken));
            return registration;
        }
        return JSON.parse(readFileSync(join(profile, 'User/settings.json')))['chat.remoteAgentHosts'][0];
    }
    function stopped() {
        if (insiders) assert.ok(!registration);
        else assert.equal(existsSync(join(profile, 'User/settings.json')), false);
    }
    const activate = () => loadExtension(insiders)({
        globalState: {
            keys: () => [...state.keys()],
            get: (k, fallback) => state.get(k) ?? fallback,
            update: (k, v) => state.set(k, v)
        },
        subscriptions: [],
        secrets: {
            get: key => secrets.get(key),
            store: (key, value) => secrets.set(key, value),
            delete: key => secrets.delete(key)
        }
    });
    activate();
    t.after(() => commands.disconnect());
    await commands.connect();
    assert.deepEqual(children, insiders ? [] : ['--agents']);
    const {address, connectionToken} = endpoint();
    const client = new WebSocket(address + '/?tkn=' + connectionToken);
    await once(client, 'open');
    client.send('{"jsonrpc":"2.0"}');
    assert.equal((await once(client, 'message'))[0].toString(), '{"jsonrpc":"2.0"}');
    const closed = once(client, 'close');
    commands.disconnect();
    await closed;
    stopped();

    // Cancelled Microsoft sign-in must not reach the secret store or another credential provider.
    const dir = mkdtempSync(join(tmpdir(), 'aca-session-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    host.target = 'fix';
    host.sessionsFile = join(dir, 'sessions.json');
    writeFileSync(host.sessionsFile, JSON.stringify({fix: {
        host:'a.env.azurecontainerapps.io', ip:'10.1.1.1', sandbox_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    }}));
    let requested;
    editor.authentication.getSession = async (provider, scopes) => {
        requested = [provider, scopes];
        throw Error('denied');
    };
    await commands.connect();
    assert.deepEqual(requested, ['microsoft', ['https://auth.adcproxy.io/.default']]);
    assert.deepEqual(children, insiders ? [] : ['--agents']);
    stopped();

    const hostKey = 'c'.repeat(64);
    const account = {id:'test-account'};
    let changed;
    let signedIn = true;
    editor.authentication.getSession = async (_, __, options) => {
        if (options.silent) assert.equal(options.account.id, account.id);
        return signedIn ? {account,accessToken:'synthetic-bearer'} : undefined;
    };
    editor.authentication.onDidChangeSessions = fn => {
        changed = fn;
        return {dispose: () => { changed = undefined; }};
    };
    editor.window.showInputBox = async () => hostKey;
    editor.window.showQuickPick = items => items[0].host ? items[0] : items[1];
    await commands.connect();
    assert.equal(secrets.size, 1);
    const local = endpoint();
    const contents = insiders ? JSON.stringify(local) : readFileSync(join(profile,'User/settings.json'), 'utf8');
    assert.ok(!contents.includes(hostKey) && !contents.includes('synthetic-bearer'));
    assert.deepEqual(children, insiders ? [] : ['--agents','--agents']);
    t.mock.method(require('node:dns/promises'), 'lookup', async () => [{address:'10.1.1.1'}]);
    let request;
    t.mock.method(require('node:https'), 'request', options => {
        request = options;
        throw Error('offline');
    });
    const remote = new WebSocket(local.address + '/?tkn=' + local.connectionToken);
    await once(remote, 'close');
    assert.equal(request.headers.Authorization, 'Bearer synthetic-bearer');
    assert.equal(request.path, '/?tkn=' + hostKey);
    signedIn = false;
    changed({provider:{id:'microsoft'}});
    await new Promise(resolve => setImmediate(resolve));
    stopped();
    assert.equal(changed, undefined);
    await commands.forget();
    assert.equal(secrets.size, 0);

    // A fresh extension instance must be able to use the saved secret even
    // after the provisioning program has removed the one-time key file.
    signedIn = true;
    const publicMap = {demo: {host: 'sandbox.eastus2.adcproxy.io', network: 'public',
        sandbox_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'}};
    writeFileSync(host.sessionsFile, JSON.stringify(publicMap));
    const keyFile = join(dir, 'host.key');
    writeFileSync(keyFile, hostKey, {mode: 0o600});
    const answers = [host.sessionsFile, ''];
    let prompts = 0;
    editor.window.showInputBox = async () => { prompts++; return answers.shift(); };
    editor.window.showInformationMessage = (_, options, action) => action;
    await commands.importWorkspace();
    assert.equal(secrets.size, 1);
    assert.ok(!JSON.stringify([...state]).includes(hostKey));
    rmSync(keyFile);
    let previous;
    for (let attempt = 0; attempt < 2; attempt++) {
        activate();
        request = undefined;
        await commands.connect();
        const entry = endpoint();
        assert.ok(previous !== entry.connectionToken);
        previous = entry.connectionToken;
        const socket = new WebSocket(entry.address + '/?tkn=' + entry.connectionToken);
        await once(socket, 'close');
        assert.equal(request.host, publicMap.demo.host);
        assert.equal(request.path, '/?tkn=' + hostKey);
        assert.equal(request.headers.Authorization, 'Bearer synthetic-bearer');
        commands.disconnect();
        stopped();
    }
    assert.equal(prompts, 2);
    publicMap.demo.host = 'changed.eastus2.adcproxy.io';
    writeFileSync(host.sessionsFile, JSON.stringify(publicMap));
    const before = children.length + registrations.length;
    await commands.connect();
    assert.equal(children.length + registrations.length, before, 'Reject a changed assignment');
    rmSync(host.sessionsFile);
    await commands.forget();
    assert.equal(secrets.size, 0);
}
