const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { connect } = require('../dist');
const transport = require('../dist/transport');

const turn = '{ "jsonrpc":"2.0", "method":"dispatchAction", "params":{"action":{"type":"chat/turnStarted","message":{"text":"private prompt"}}}, "unknown":123456789123456789 }';
const other = turn.replace('chat/turnStarted', 'chat/turnCancelled');
const notification = turn.replace('dispatchAction', 'action');

// Exercise the real loopback relay, including shutdown of both sockets.
async function relay(t: import('node:test').TestContext, beforeTurn: (signal: AbortSignal) => Promise<void>, register = true) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    t.after(() => { for (const peer of server.clients) peer.terminate(); server.close(); });
    const url = 'ws://127.0.0.1:' + server.address().port;
    const { upstream } = transport;
    t.mock.method(transport, 'upstream', (_, __, ___, signal) =>
        upstream({ kind: 'direct', url, auth: 'none' }, '', undefined, signal));
    t.mock.method(require('../dist/registration'), 'register', async () => {});
    const seen: string[] = [];
    const events: string[] = [];
    const ready = new EventEmitter();
    server.on('connection', peer => peer.on('message', data => seen.push(data.toString())));
    const bridge = await connect({
        target: 'demo', foundryAccount: register ? 'example' : undefined,
        assignment: { sandbox_id: 'aaaaaaaa-1111-4111-8111-111111111111', host: 'fix.env.azurecontainerapps.io', ip: '10.1.1.1' }
    }, {
        credential: async () => 'a'.repeat(64), accessToken: async () => 'bearer', beforeTurn,
        log: event => { events.push(event); ready.emit(event); }
    });
    t.after(bridge.close);
    async function pair() {
        const connected = once(ready, 'connected');
        const accepted = once(server, 'connection');
        const client = new WebSocket(bridge.url);
        await once(client, 'open');
        const [remote] = await accepted;
        await connected;
        return { client, remote };
    }
    return { bridge, pair, seen, events };
}

function burst(client: import('ws') & { _socket: import('node:net').Socket }, messages: string[]) {
    // Put multiple frames in the same TCP write to exercise pause() races.
    const socket = client._socket;
    socket.cork();
    for (const message of messages) client.send(message);
    socket.uncork();
}

test('only client dispatchAction turn starts wait, preserving order, reverse traffic and bytes', { timeout: 5000 }, async t => {
    const checks = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let calls = 0;
    const { pair, seen } = await relay(t, async () => {
        const index = calls++;
        started[index].resolve();
        await checks[index].promise;
    });
    const { client, remote } = await pair();
    assert.equal(calls, 0);
    const second = turn.replace('private prompt', 'next prompt');
    const frames = [notification, other, turn, other, second];
    burst(client, frames);
    await started[0].promise;
    const response = once(client, 'message');
    remote.send(turn);
    assert.equal((await response)[0].toString(), turn);
    const pong = once(client, 'pong');
    client.ping();
    await pong;
    assert.equal(calls, 1);
    assert.deepEqual(seen, frames.slice(0, 2));
    const reachedSecond = new Promise<void>(resolve => remote.on('message', () => { if (seen.length === 4) resolve(); }));
    checks[0].resolve();
    await Promise.all([reachedSecond, started[1].promise]);
    assert.deepEqual(seen, frames.slice(0, 4));
    const last = once(remote, 'message');
    checks[1].resolve();
    await last;
    assert.deepEqual(seen, frames);
    assert.equal(calls, 2);
});

test('a target without a registered model never invokes the hook', { timeout: 5000 }, async t => {
    let calls = 0;
    const { pair, seen } = await relay(t, async () => { calls++; }, false);
    const { client, remote } = await pair();
    const received = once(remote, 'message');
    client.send(turn);
    await received;
    assert.deepEqual(seen, [turn]);
    assert.equal(calls, 0);
});

test('failed check drops the entire pending burst without replay, logging or affecting another client', { timeout: 5000 }, async t => {
    let calls = 0;
    const { pair, seen, events } = await relay(t, async () => {
        if (++calls === 1) throw Error('private token');
    });
    const healthy = await pair();
    const { client, remote } = await pair();
    const closed = Promise.all([once(client, 'close'), once(remote, 'close')]);
    burst(client, [turn, other, turn]);
    const [[, reason]] = await closed;
    assert.equal(reason.length, 0);
    assert.deepEqual(seen, []);
    const received = once(healthy.remote, 'message');
    healthy.client.send(turn);
    await received;
    await pair();
    assert.equal(calls, 2);
    assert.deepEqual(seen, [turn]);
    assert.deepEqual(events, ['connected', 'connected', 'connected']);
});

for (const stop of ['client', 'remote', 'shutdown', 'timeout', 'overflow']) {
    test('pending turn is cancelled on ' + stop + ' even if the hook ignores abort', { timeout: 5000 }, async t => {
        const started = Promise.withResolvers<AbortSignal>();
        const late = Promise.withResolvers<void>();
        const { bridge, pair, seen } = await relay(t, async signal => {
            started.resolve(signal);
            await late.promise;
        });
        const { client, remote } = await pair();
        const closed = Promise.all([once(client, 'close'), once(remote, 'close')]);
        if (stop === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
        client.send(turn);
        const signal = await started.promise;
        assert.equal(signal.aborted, false);
        if (stop === 'shutdown') bridge.close();
        if (stop === 'client') client.close(1000);
        if (stop === 'remote') remote.close(1000);
        if (stop === 'timeout') t.mock.timers.tick(105_000);
        if (stop === 'overflow') burst(client, Array(1024).fill('{"jsonrpc":"2.0"}'));
        const [[code]] = await closed;
        if (stop === 'client' || stop === 'remote') assert.equal(code, 1000);
        assert.equal(signal.aborted, true);
        late.resolve();
        assert.deepEqual(seen, []);
    });
}
