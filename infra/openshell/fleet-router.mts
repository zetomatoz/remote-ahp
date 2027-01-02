import { createServer } from 'node:https';
import { developer } from './gateway.mts';
import { allocate, validate, type Fleet, type Store } from './fleet.mts';
import { read, store } from './fleet-store.mts';
import type { RequestListener } from 'node:http';
import type { JWTVerifyGetKey } from 'jose';

export function intake(config: Fleet, ledger: Store, keys?: JWTVerifyGetKey): RequestListener {
    validate(config);
    const identify = developer(config, keys);
    return async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const select = req.method === 'GET' && req.url === '/select';
        const method = req.method;
        if (req.headers.host !== config.host || req.headers.origin !== undefined ||
            req.headersDistinct.authorization?.length !== 1 || req.headers['transfer-encoding'] ||
            Number(req.headers['content-length'] ?? 0) !== 0 ||
            (!select && (req.url !== '/v1/me/sandbox' || (method !== 'POST' && method !== 'GET')))) {
            res.writeHead(403).end(); return;
        }
        const identity = await identify(req.headers.authorization!).catch(() => undefined);
        if (!identity) { res.writeHead(403).end(); return; }
        try {
            const route = await allocate(config, ledger, identity.ownerId, select ? 'select' : method === 'POST' ? 'POST' : 'GET');
            if (select) res.writeHead(204, { 'X-Ahp-Route': route }).end();
            else res.writeHead(route === 'unassigned' ? 409 : route === 'full' ? 429 : 202).end();
        } catch { res.writeHead(503).end(); }
    };
}
export function start() {
    const config: Fleet = JSON.parse(read('/etc/ahp/fleet.json'));
    const server = createServer({
        cert: read('/tls/tls.crt'), key: read('/tls/tls.key'), minVersion: 'TLSv1.2',
        headersTimeout: 10000, requestTimeout: 15000
    }, intake(config, store(config)));
    server.maxConnections = 128;
    server.listen(8443, '0.0.0.0');
}
