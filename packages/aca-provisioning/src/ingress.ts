// Runs in the outer sandbox as an unprivileged OS user, outside the developer container.
// The extension supplies only a SHA-256 verifier for a random 256-bit client key.
// Never forward a client-supplied path, cookies or authorization headers to the container.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const keyPattern = /^[0-9a-f]{64}$/;
function upstream(port: number, internalKey: string, requestKey: string) {
    return request({
        host: '127.0.0.1', port, agent: false, path: '/?tkn=' + internalKey,
        headers: { Connection: 'Upgrade', Upgrade: 'websocket',
            'Sec-WebSocket-Key': requestKey, 'Sec-WebSocket-Version': '13' }
    });
}

export function gate(verifier: Buffer, internalKey: string, port = 18080) {
    if (verifier.length !== 32 || !keyPattern.test(internalKey)) throw Error();
    const server = createServer({ maxHeaderSize: 16384, headersTimeout: 15000 }, (_, res) => res.writeHead(403).end());
    server.on('upgrade', (req, client, head) => {
        const match = /^\/\?tkn=([a-f0-9]{64})$/.exec(req.url ?? '');
        const requestKey = req.headers['sec-websocket-key'];
        client.on('error', () => client.destroy());
        if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
            req.headers['sec-websocket-version'] !== '13' || !requestKey || !/^[\w+/]{22}==$/.test(requestKey) ||
            !match || !timingSafeEqual(verifier, createHash('sha256').update(match[1]).digest())) {
            client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
            return;
        }
        const remote = upstream(port, internalKey, requestKey);
        const timer = setTimeout(() => remote.destroy(), 15000);
        client.once('close', () => remote.destroy());
        remote.once('error', () => client.destroy());
        remote.once('close', () => clearTimeout(timer));
        remote.once('response', response => { response.destroy(); client.destroy(); });
        remote.once('upgrade', (response, peer, extra) => {
            clearTimeout(timer);
            const accept = response.headers['sec-websocket-accept'];
            if (client.destroyed || response.statusCode !== 101 || !accept || !/^[\w+/]{27}=$/.test(accept)) {
                peer.destroy();
                client.destroy();
                return;
            }
            peer.on('error', () => peer.destroy());
            peer.once('close', () => client.destroy());
            client.once('close', () => peer.destroy());
            client.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
            if (extra.length) client.write(extra);
            if (head.length) peer.write(head);
            client.pipe(peer).pipe(client);
        });
        remote.end();
    });
    return server;
}

async function ready(internalKey: string) {
    return new Promise<boolean>(resolve => {
        const probe = upstream(18080, internalKey, randomBytes(16).toString('base64'));
        probe.setTimeout(3000, () => probe.destroy());
        probe.on('error', error => {
            const code = (error as NodeJS.ErrnoException).code;
            process.stdout.write(code === 'ECONNREFUSED' ? 'refused\n' : 'reset\n');
            resolve(false);
        });
        probe.on('response', response => {
            process.stdout.write([401,403].includes(response.statusCode ?? 0) ? 'denied\n' : 'unavailable\n');
            response.destroy();
            resolve(false);
        });
        probe.on('upgrade', (response, peer) => { peer.destroy(); resolve(response.statusCode === 101); });
        probe.end();
    });
}

async function start() {
    process.stdout.write('loading\n');
    const [verifier, internalKey] = readFileSync(0, 'utf8').trim().split('\n');
    if (!keyPattern.test(verifier) || !keyPattern.test(internalKey)) throw Error();
    for (let attempt = 0; attempt < 50; attempt++) {
        if (await ready(internalKey)) {
            process.stdout.write('binding\n');
            const server = gate(Buffer.from(verifier, 'hex'), internalKey);
            server.listen(8080, '0.0.0.0');
            await once(server, 'listening');
            process.stdout.write('ready\n');
            return;
        }
        await sleep(1000);
    }
    throw Error();
}

if (process.argv[2] === '--serve') start().catch(() => process.exit(1));
