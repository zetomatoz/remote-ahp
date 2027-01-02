import { setTimeout as delay } from 'node:timers/promises';
import type { TokenProvider } from '@remote-ahp/core';

export class NoSandboxCapacity extends Error {}

type Gateway = { host: string; tenant: string; clientId: string; apiId: string };

// Shared by the private packager and editor. Only a public DNS name and three
// distinct application/directory IDs may be carried by this configuration.
export function gateway(value: unknown): Gateway {
    if (!value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'apiId,clientId,host,tenant') throw Error();
    const { host, tenant, clientId, apiId } = value as Gateway;
    const ids = [tenant, clientId, apiId];
    if (typeof host !== 'string' || host.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        !ids.every(id => typeof id === 'string' && id !== '00000000-0000-0000-0000-000000000000' &&
            /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) ||
        new Set(ids.map(id => id.toLowerCase())).size !== ids.length) throw Error();
    return { host, tenant, clientId, apiId };
}

// Only the explicit connection command can reserve capacity. A local WebSocket
// reconnect never calls this endpoint. Never retry an uncertain POST.
export async function prepareSandbox(host: string, token: TokenProvider, stop: AbortSignal,
    approve: () => Promise<boolean>, send = fetch, pollMs = 2500) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(420000)]);
    let method = 'GET', first = true;
    while (true) {
        signal.throwIfAborted();
        const bearer = await token(signal);
        signal.throwIfAborted();
        const result = await send('https://' + host + '/v1/me/sandbox', {
            method, signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
            credentials: 'omit', cache: 'no-store', redirect: 'error',
            headers: { Authorization: 'Bearer ' + bearer }
        });
        await result.body?.cancel();
        signal.throwIfAborted();
        if (result.status === 204) return true;
        if (first && result.status === 409) {
            if (!await approve()) return false;
            first = false;
            method = 'POST';
            continue;
        }
        if (method === 'POST' && result.status === 429) throw new NoSandboxCapacity();
        if (result.status !== 202) throw Error('Workspace unavailable.');
        first = false;
        method = 'GET';
        await delay(pollMs, undefined, { signal });
    }
}
