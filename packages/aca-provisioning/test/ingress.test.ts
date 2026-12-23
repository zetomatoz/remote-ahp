import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { gate } from '../dist/ingress.js';

const host = '127.0.0.1';
const key = randomBytes(32).toString('hex');
const verifier = createHash('sha256').update(key).digest();
const inner = randomBytes(32).toString('hex');

async function listen(server: Server) {
    server.listen(0, host);
    await once(server, 'listening');
    return (server.address() as AddressInfo).port;
}

test('the sandbox listener authenticates before dialing and forwards only fresh upgrade headers', {timeout: 5000}, async t => {
    assert.throws(() => gate(Buffer.alloc(1), inner));
    assert.throws(() => gate(verifier, 'bad'));
    let hits = 0;
    const upstream = createServer();
    const endpoint = gate(verifier, inner, await listen(upstream));
    const port = await listen(endpoint);
    t.after(() => { endpoint.close(); upstream.close(); });
    upstream.on('upgrade', (req, socket) => {
        hits++;
        assert.equal(req.url, '/?tkn=' + inner);
        for (const field of ['authorization', 'cookie', 'origin', 'x-extra']) assert.equal(req.headers[field], undefined);
        socket.on('error', () => socket.destroy());
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
            'a'.repeat(27) + '=\r\nSet-Cookie: private\r\n\r\n');
        socket.once('data', bytes => socket.end(bytes));
    });
    function open(path: string, upgrade = true) {
        return request({host, port, path, agent:false, headers: upgrade ? {
            Connection:'Upgrade', Upgrade:'websocket', 'Sec-WebSocket-Version':'13',
            'Sec-WebSocket-Key':randomBytes(16).toString('base64'), Authorization:'private',
            Cookie:'private', Origin:'https://example.org', 'X-Extra':'private'
        } : {}});
    }
    for (const path of ['/', '/?tkn=' + inner, '/?tkn=' + key + '&extra=1', '/bad?tkn=' + key, '/?tkn=' + key]) {
        const client = open(path, path !== '/?tkn=' + key);
        client.end();
        const [response] = await once(client, 'response');
        response.resume();
        assert.equal(response.statusCode, 403);
    }
    assert.equal(hits, 0);
    for (let i = 0; i < 2; i++) {
        const client = open('/?tkn=' + key);
        client.end();
        const [response, connection] = await once(client, 'upgrade');
        assert.equal(response.statusCode, 101);
        assert.equal(response.headers['set-cookie'], undefined);
        connection.write('hello');
        const [bytes] = await once(connection, 'data');
        assert.equal(bytes.toString(), 'hello');
        connection.destroy();
    }
    assert.equal(hits, 2);
});
