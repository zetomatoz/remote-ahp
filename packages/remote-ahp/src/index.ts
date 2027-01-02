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
    /** Fresh, per-upgrade bearer on a direct WSS connection. Mutually exclusive with static credentials and ACA. */
    bearerToken?: TokenProvider;
    accessToken?: TokenProvider;
    /** Check each client turn on a target with a registered model. Failure or a 105s timeout closes only that pair. */
    beforeTurn?: (signal: AbortSignal) => Promise<void>;
    signal?: AbortSignal;
    log?: (event: 'connected' | 'failed' | 'registration lost') => void;
}

async function checkTurn(from: WebSocket, to: WebSocket, pair: AbortSignal, check: NonNullable<Options['beforeTurn']>) {
    const pending = new AbortController();
    const cancel = () => pending.abort();
    const signal = AbortSignal.any([pair, pending.signal]);
    const timer = setTimeout(cancel, 105_000);
    from.once('close', cancel);
    to.once('close', cancel);
    try {
        await cancellable(() => check(signal), signal);
    } finally {
        clearTimeout(timer);
        from.off('close', cancel);
        to.off('close', cancel);
    }
}

function forward(from: WebSocket, to: WebSocket, abort: () => void, signal: AbortSignal, beforeTurn?: Options['beforeTurn']) {
    // pause() cannot stop frames already parsed from the same socket read.
    const frames: { data: Buffer; turn: boolean }[] = [];
    let bytes = 0;
    const open = () => !signal.aborted && from.readyState === WebSocket.OPEN && to.readyState === WebSocket.OPEN;
    async function drain() {
        while (frames.length && open()) {
            const { data, turn } = frames[0];
            if (turn && beforeTurn) {
                // Continue processing close and ping frames during a slow check.
                from.resume();
                await checkTurn(from, to, signal, beforeTurn);
                if (!open()) return;
            }
            // Preserve the original bytes, including unknown fields and whitespace.
            from.pause();
            await new Promise<void>((resolve, reject) =>
                to.send(data, { binary: false }, err => err ? reject(err) : resolve()));
            bytes -= data.length;
            frames.shift();
        }
        from.resume();
    }
    from.on('message', (data, binary) => {
        try {
            if (!open()) return;
            if (binary || !Buffer.isBuffer(data) || frames.length >= 1024 ||
                bytes + data.length > maxPayload || to.bufferedAmount > maxPayload) return abort();
            const frame = JSON.parse(data.toString());
            if (frame?.jsonrpc !== '2.0') return abort();
            const turn = frame.method === 'dispatchAction' && frame.params?.action?.type === 'chat/turnStarted';
            bytes += data.length;
            frames.push({ data, turn });
            if (frames.length === 1) drain().catch(() => {
                frames.length = 0;
                if (open()) abort();
            });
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

async function cancellable<T>(operation: () => Promise<T>, signal: AbortSignal) {
    signal.throwIfAborted();
    let abort: () => void;
    try {
        return await new Promise<T>((resolve, reject) => {
            abort = () => reject(Error());
            signal.addEventListener('abort', abort, { once: true });
            operation().then(resolve, reject);
        });
    } finally {
        signal.removeEventListener('abort', abort!);
    }
}

async function credential(target: Destination, options: Options, signal: AbortSignal) {
    if (target.kind === 'direct' && target.auth === 'none') return '';
    const get = options.credential;
    if (!get) throw Error();
    return cancellable(() => get(target), signal);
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
        let secret = '';
        const bearer = options.bearerToken;
        if (bearer) {
            if (options.credential || options.accessToken || target.kind !== 'direct' ||
                target.auth !== 'bearer' || !target.url.startsWith('wss://')) throw Error();
            // Check the live agent route before giving the editor a local address.
            const probe = await upstream(target, '', bearer, signal);
            probe.terminate();
        } else {
            secret = await credential(target, options, signal);
            validateSecret(target, secret);
        }
        signal.throwIfAborted();
        if (target.kind === 'aca' && !options.accessToken) throw Error();
        let beforeTurn: Options['beforeTurn'];
        if (target.kind === 'aca' && target.foundryAccount) {
            const registration = await upstream(target, secret, options.accessToken, signal);
            registration.once('close', () => {
                if (!signal.aborted) { options.log?.('registration lost'); close(); }
            });
            await register(registration, target.foundryAccount, signal, target.foundryModel);
            beforeTurn = options.beforeTurn;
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
                upstream(target, secret, target.kind === 'aca' ? options.accessToken : bearer, pair.signal).then(remote => {
                    if (pair.signal.aborted) return remote.terminate();
                    socket.off('close', abort);
                    forward(client, remote, abort, pair.signal, beforeTurn);
                    forward(remote, client, abort, pair.signal);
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
