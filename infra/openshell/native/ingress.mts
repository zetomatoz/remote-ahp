import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { developer } from '../gateway.mts';
import type { Slot } from '../first-use.mts';

const maxPayload = 16 * 1024 * 1024;

// Authenticate again at the assigned connector. Only AHP messages cross into
// the guest, and only its private contributor may manage model credentials.
export function attach(server: Server, config: Pick<Slot, 'host' | 'ownerId'>, identify: ReturnType<typeof developer>,
    open: () => Promise<{ port: number; signal: AbortSignal }>, hostToken: string) {
    if (!/^[a-f0-9]{64}$/.test(hostToken)) throw Error();
    const peers = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });
    server.maxConnections = 16;
    server.on('upgrade', async (req, socket, head) => {
        let client: WebSocket | undefined, remote: WebSocket | undefined, signal: AbortSignal | undefined;
        let timer = setTimeout(close, 60000);
        function close() {
            clearTimeout(timer);
            signal?.removeEventListener('abort', close);
            client?.terminate();
            remote?.terminate();
            socket.destroy();
        }
        socket.once('error', close).once('close', close);
        function pipe(from: WebSocket, to: WebSocket) {
            from.on('message', (data, binary) => {
                try {
                    if (binary || to.readyState !== WebSocket.OPEN || to.bufferedAmount > maxPayload)
                        return close();
                    const m = JSON.parse(data.toString());
                    const plain = JSON.stringify(m);
                    if (
                        m?.jsonrpc !== '2.0' ||
                        plain.includes('openshell:resolve:') ||
                        plain.includes(hostToken) ||
                        (from === client &&
                            (m.method === 'authenticate' ||
                                String(m.params?.action?.type).startsWith('root/modelSource')))
                    )
                        return close();
                    from.pause();
                    to.send(data, { binary: false }, (err) => (err ? close() : from.resume()));
                } catch {
                    close();
                }
            });
        }
        try {
            if (
                req.method !== 'GET' ||
                req.url !== '/ahp' ||
                req.headers.host !== config.host ||
                req.headers.origin !== undefined ||
                req.headers['sec-websocket-protocol'] !== undefined ||
                req.headersDistinct.authorization?.length !== 1 ||
                peers.clients.size >= 8
            )
                throw Error();
            const { ownerId, expires } = await identify(req.headers.authorization!);
            if (ownerId !== config.ownerId) throw Error();
            if (socket.destroyed) return;
            const route = await open();
            signal = route.signal;
            signal.throwIfAborted();
            if (socket.destroyed) return;
            signal.addEventListener('abort', close, { once: true });
            const upstream = (remote = new WebSocket('ws://127.0.0.1:' + route.port + '/?tkn=' + hostToken, {
                followRedirects: false,
                perMessageDeflate: false,
                maxPayload,
                handshakeTimeout: 10000
            }));
            upstream
                .once('error', close)
                .once('close', close)
                .once('open', () => {
                    if (socket.destroyed || expires <= Date.now() || peers.clients.size >= 8) return close();
                    upstream.pause();
                    clearTimeout(timer);
                    timer = setTimeout(close, Math.min(expires - Date.now(), 2147483647));
                    peers.handleUpgrade(req, socket, head, (ws) => {
                        client = ws;
                        ws.once('error', close).once('close', close);
                        pipe(ws, upstream);
                        pipe(upstream, ws);
                        upstream.resume();
                    });
                });
        } catch {
            if (!socket.destroyed) socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            close();
        }
    });
}
