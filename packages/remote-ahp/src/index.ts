import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { Socket } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { Host, Destination, resolveHost, validateSecret, TokenProvider } from './target';
import { maxPayload, upstream } from './transport';
import { register } from './registration';

export { Host, Destination, resolveHost, validateSecret, TokenProvider };
export { ingressScope, authModes, isWebSocket, validateHost, type Auth, type FoundryModel } from './target';
export { settings, createProfile, localEndpoint } from './profile';

export interface Options {
    credential?: (target: Readonly<Destination>) => Promise<string>;
    accessToken?: TokenProvider;
    signal?: AbortSignal;
    log?: (event: 'connected' | 'failed' | 'registration lost') => void;
}

function forward(from: WebSocket, to: WebSocket, abort: () => void) {
    from.on('message', (data, binary) => {
        try {
            if (binary || JSON.parse(data.toString())?.jsonrpc !== '2.0' ||
                to.bufferedAmount > maxPayload) return abort();
            if (to.readyState !== WebSocket.OPEN) return;
            // Preserve unknown fields and whitespace. Bound pending writes on slow links.
            from.pause();
            to.send(data, { binary: false }, err => err ? abort() : from.resume());
        } catch { abort(); }
    });
    from.once('close', code => {
        if (code === 1006) return abort();
        if (to.readyState !== WebSocket.OPEN) return;
        to.close(code === 1005 ? 1000 : code);
        const timer = setTimeout(abort, 5000);
        to.once('close', () => clearTimeout(timer));
    });
    from.once('error', abort);
}

async function credential(target: Destination, options: Options, signal: AbortSignal) {
    if (target.kind === 'direct' && target.auth === 'none') return '';
    if (!options.credential) throw Error();
    let abort: () => void;
    const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(Error());
        signal.addEventListener('abort', abort, { once: true });
    });
    try {
        return await Promise.race([options.credential(target), cancelled]);
    } finally {
        signal.removeEventListener('abort', abort!);
    }
}

export async function connect(host: Host, options: Options = {}) {
    const target = Object.freeze(resolveHost(host));
    const lifetime = new AbortController();
    const signal = lifetime.signal;
    const sockets = new Set<Socket>();
    const server = createServer((_, res) => res.writeHead(403).end());
    const wss = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });
    const local = Buffer.from('/?tkn=' + randomBytes(32).toString('hex'));
    let finish!: () => void;
    const closed = new Promise<void>(resolve => { finish = resolve; });
    function close() {
        if (signal.aborted) return;
        options.signal?.removeEventListener('abort', close);
        lifetime.abort();
        for (const socket of sockets) socket.destroy();
        wss.close();
        server.close(() => finish());
    }

    try {
        options.signal?.throwIfAborted();
        options.signal?.addEventListener('abort', close, { once: true });
        const secret = await credential(target, options, signal);
        validateSecret(target, secret);
        signal.throwIfAborted();
        if (target.kind === 'aca' && !options.accessToken) throw Error();
        if (target.kind === 'aca' && target.foundryAccount) {
            const registration = await upstream(target, secret, options.accessToken, signal);
            registration.once('close', () => {
                if (!signal.aborted) { options.log?.('registration lost'); close(); }
            });
            await register(registration, target.foundryAccount, signal, target.foundryModel);
        }
        signal.throwIfAborted();
        server.on('connection', socket => {
            sockets.add(socket);
            socket.once('close', () => sockets.delete(socket));
        });
        server.on('upgrade', (request, socket, head) => {
            socket.on('error', () => socket.destroy());
            const path = Buffer.from(request.url ?? '');
            if (path.length !== local.length || !timingSafeEqual(path, local)) {
                socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
                return;
            }
            wss.handleUpgrade(request, socket, head, client => {
                const pair = new AbortController();
                function abort() { pair.abort(); client.terminate(); }
                client.on('error', abort);
                if (signal.aborted) return abort();
                client.pause();
                socket.once('close', abort);
                signal.addEventListener('abort', abort, { once: true });
                client.once('close', () => signal.removeEventListener('abort', abort));
                upstream(target, secret, options.accessToken, pair.signal).then(remote => {
                    if (pair.signal.aborted) return remote.terminate();
                    socket.off('close', abort);
                    forward(client, remote, abort);
                    forward(remote, client, abort);
                    options.log?.('connected');
                    remote.resume();
                    client.resume();
                }).catch(() => {
                    if (!pair.signal.aborted) options.log?.('failed');
                    abort();
                });
            });
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening', { signal });
        server.on('error', close);
        const address = server.address();
        if (!address || typeof address === 'string') throw Error();
        return { url: 'ws://127.0.0.1:' + address.port + local, close, closed };
    } catch {
        close();
        throw Error('Bridge setup failed.');
    }
}
