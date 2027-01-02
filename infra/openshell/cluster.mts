import { once } from 'node:events';
import type { Server } from 'node:http';
import { createServer as tcp, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { platformClient } from './cluster-rpc.mts';
import type { Slot } from './first-use.mts';
import { launch } from './native/direct.mts';
import { attach } from './native/ingress.mts';
import type { developer } from './gateway.mts';

type Client = ReturnType<typeof platformClient>;

// Forward only Agent Host to a private loopback socket. Bound both directions
// by pausing the source when the destination applies backpressure.
export async function endpoint(forward: () => ReturnType<Client['forward']>, signal: AbortSignal) {
    const sockets = new Set<Socket>();
    const listener = tcp(socket => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
        socket.on('error', () => socket.destroy());
        socket.pause();
        try {
            const call = forward();
            if (signal.aborted || socket.destroyed) return call.cancel();
            const finish = () => { socket.destroy(); call.cancel(); };
            socket.once('close', () => call.cancel());
            call.once('error', finish).once('end', () => socket.end());
            call.on('data', ({ data }) => {
                if (!data || socket.destroyed) return finish();
                if (!socket.write(data)) call.pause();
            });
            socket.on('drain', () => call.resume());
            socket.on('data', data => { if (!call.write({ data: Buffer.from(data) })) socket.pause(); });
            call.on('drain', () => socket.resume());
            socket.resume();
        } catch { socket.destroy(); }
    });
    listener.maxConnections = 16;
    listener.listen({ host: '127.0.0.1', port: 0, signal });
    signal.addEventListener('abort', () => { for (const socket of sockets) socket.destroy(); }, { once: true });
    await once(listener, 'listening', { signal });
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error();
    return address.port;
}

export async function serve(server: Server, slot: Slot, client: Client,
    verify: () => Promise<void>, identify: ReturnType<typeof developer>) {
    const life = new AbortController(), signal = life.signal;
    let ready = false;
    function stop() {
        if (signal.aborted) return;
        life.abort();
        client.grpc.close();
        // Never report a stale 204 after losing the contributor. Kubernetes
        // restarts this connector against the already sealed sandbox ID.
        if (ready) {
            console.error('Agent Host unavailable');
            process.exit(1);
        }
    }
    function shutdown() { ready = false; stop(); server.close(); }
    process.once('SIGTERM', shutdown).once('SIGINT', shutdown);
    async function route() {
        signal.throwIfAborted();
        try { await verify(); }
        catch { stop(); throw Error('Sandbox no longer available'); }
        signal.throwIfAborted();
        return { port, signal };
    }
    const port = await endpoint(() => client.forward(slot.workspace, slot.name), signal);
    try {
        const token = await launch(client, slot, signal, stop);
        await route();
        attach(server, slot, identify, route, token);
    } catch {
        stop();
        throw Error('Agent Host launch failed');
    }
    ready = true;
    void (async () => {
        while (!signal.aborted) {
            await delay(45000, undefined, { signal }).catch(() => { });
            if (!signal.aborted) await route().catch(stop);
        }
    })();
}
