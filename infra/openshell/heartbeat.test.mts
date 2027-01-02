import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { modelSource, registerModel } from '../../packages/remote-ahp/dist/registration.js';
import { answerHostPings } from './native/heartbeat.mts';

const channel = 'ahp-root://';
const ping = (id: number) => ({ jsonrpc: '2.0', id, method: 'ping', params: { channel } });
const response = (id: number, result: unknown = null) => ({ jsonrpc: '2.0', id, result });

function peer() {
    const sent: any[] = [];
    const socket = Object.assign(new EventEmitter(), {
        readyState: WebSocket.OPEN as number, resume() { }, fail: false,
        send(text: string, done?: (error?: Error) => void) {
            sent.push(JSON.parse(text));
            done?.(this.fail ? Error('send failed') : undefined);
        },
        terminate() { this.readyState = WebSocket.CLOSED; socket.emit('close'); }
    });
    const deliver = (frame: object, binary = false) =>
        socket.emit('message', Buffer.from(JSON.stringify(frame)), binary);
    return { socket, ws: socket as unknown as WebSocket, deliver, sent };
}

test('a model contributor answers per-connection pings after its registration listener has gone', async () => {
    const { ws, socket, deliver, sent } = peer();
    const model = {
        profileId: 'shared', revision: '1', modelId: 'gpt-5-nano',
        baseUrl: 'https://example.openai.azure.com/openai/v1', wireApi: 'responses'
    } as const;
    const source = modelSource(model);
    const state = {
        modelSources: [{ ...source, id: source.modelSourceId }],
        agents: [{ provider: 'copilotcli', models: [{ id: 'modelsource~abc/gpt-5-nano' }] }]
    };
    answerHostPings(ws);
    let authenticated = 0;
    const registered = registerModel(ws, model, AbortSignal.timeout(2000), async () => { authenticated++; });
    const tick = () => new Promise<void>(resolve => setImmediate(resolve));
    deliver(response(1, { protocolVersion: '1.2.0' }));
    await tick();
    deliver(response(2, {}));
    await tick();
    deliver(response(3, state));
    await tick();
    deliver(response(4, state));
    await registered;
    assert.equal(authenticated, 1);
    assert.equal(socket.listenerCount('message'), 1);
    const before = sent.length;
    // The host sends one reverse request after each 10-second idle interval.
    for (const id of [1, 2, 3, 4, 5]) deliver(ping(id));
    assert.deepEqual(sent.slice(before), [1, 2, 3, 4, 5].map(id => response(id)));
    socket.terminate();
    assert.equal(socket.listenerCount('message'), 0);
});

test('only exact text AHP root ping requests are answered, with no echoed payload', () => {
    const { ws, socket, deliver, sent } = peer();
    answerHostPings(ws);
    const frame = ping(1);
    deliver(frame, true);
    socket.emit('message', Buffer.from('{'), false);
    for (const change of [{ method: 'other' }, { jsonrpc: '1.0' }, { id: 'private' }, { id: 0 }, { id: 1.1 },
    { id: Number.MAX_SAFE_INTEGER + 1 }, { id: undefined }, { params: { channel: 'ahp-chat:/example' } },
    { params: { channel, extra: 'private' } }, { result: null }, { params: undefined }]) deliver({ ...frame, ...change });
    assert.deepEqual(sent, []);
    socket.fail = true;
    deliver(frame);
    assert.deepEqual(sent, [response(1)]);
    assert.equal(socket.readyState, WebSocket.CLOSED);
    assert.equal(socket.listenerCount('message'), 0);
});
