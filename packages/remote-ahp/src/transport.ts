import { Agent as HttpsAgent } from 'node:https';
import { Agent as HttpAgent } from 'node:http';
import { lookup } from 'node:dns/promises';
import { WebSocket, type ClientOptions } from 'ws';
import { Destination, TokenProvider, validateSecret } from './target';

export const maxPayload = 16 * 1024 * 1024;

// The setup deadline covers DNS, identity and TLS. Once open, only the owner
// cancels the socket. Some editor identity providers cannot cancel a pending UI call.
export async function upstream(target: Destination, secret: string, token: TokenProvider | undefined,
    lifetime: AbortSignal): Promise<WebSocket> {
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, lifetime]);
    const timer = setTimeout(() => control.abort(), 75000);
    try {
        return await Promise.race([
            open(target, secret, token, signal),
            new Promise<never>((_, reject) => {
                if (signal.aborted) reject(Error());
                else signal.addEventListener('abort', () => reject(Error()), { once: true });
            })
        ]);
    } finally { clearTimeout(timer); }
}

async function open(target: Destination, secret: string, token: TokenProvider | undefined,
    signal: AbortSignal): Promise<WebSocket> {
    signal.throwIfAborted();
    const options: ClientOptions = {
        followRedirects: false, perMessageDeflate: false, maxPayload, handshakeTimeout: target.kind === 'direct' && token ? 70000 : 15000
    };
    const url = new URL(target.kind === 'aca' ? 'wss://' + target.host + '/' : target.url);
    options.agent = url.protocol === 'wss:' ? new HttpsAgent() : new HttpAgent();
    if (target.kind === 'aca') {
        if (!token) throw Error();
        if (target.network !== 'public') {
            const answers = await lookup(target.host, { all: true });
            if (!answers.length || answers.some(answer => answer.address !== target.ip)) throw Error();
            // Retain the hostname for SNI, certificate verification and HTTP routing.
            options.family = 4;
            options.agent = new HttpsAgent({ family: 4, lookup: (_, __, done) => done(null, target.ip, 4) });
        }
        signal.throwIfAborted();
        const bearer = await token(signal);
        if (!bearer) throw Error();
        options.headers = { Authorization: 'Bearer ' + bearer };
        url.searchParams.set('tkn', secret);
    } else if (target.auth === 'token') url.searchParams.set('tkn', secret);
    else if (target.auth === 'bearer') {
        const bearer = token ? await token(signal) : secret;
        validateSecret(target, bearer);
        options.headers = { Authorization: 'Bearer ' + bearer };
    }

    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, options);
        const abort = () => ws.terminate();
        signal.addEventListener('abort', abort, { once: true });
        ws.on('error', () => { reject(Error()); ws.terminate(); });
        ws.once('close', () => { signal.removeEventListener('abort', abort); reject(Error()); });
        ws.once('open', () => {
            ws.pause();
            const ping = setInterval(() => {
                if (ws.readyState === WebSocket.OPEN) ws.ping();
            }, 7000);
            ws.once('close', () => clearInterval(ping));
            resolve(ws);
        });
    });
}
