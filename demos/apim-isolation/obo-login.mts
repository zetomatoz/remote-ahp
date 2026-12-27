// The operator runs this once per user. Open the printed loopback URL in that
// user's browser profile. Microsoft handles the credentials and APIM owns OAuth.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { loginSession } from './obo-enroll.mts';

async function main(label: string) {
    assert(process.argv.length === 3 && (label === 'alpha' || label === 'beta'));
    const session = await loginSession(label);
    if (await session.connected()) {
        console.log(label, 'already connected. Verify the owner with the gateway check.');
        return;
    }

    const start = '/' + randomUUID() + '/signin';
    const callback = '/' + randomUUID() + '/return';
    let used = false;
    let returning = false;
    let finished = false;
    let host: string;
    let timer: NodeJS.Timeout;
    const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Connection', 'close');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        if (finished || returning || req.method !== 'GET' || req.headers.host !== host || !req.url?.startsWith('/'))
            return res.writeHead(404).end();
        try {
            const origin = 'http://' + host;
            if (!used && req.url === start) {
                used = true;
                const location = await session.url(origin + callback);
                return res.writeHead(303, { Location: location }).end();
            }
            if (!used || req.url.split('?')[0] !== callback) return res.writeHead(404).end();

            // The redirect alone proves nothing. Only accept Connected for this
            // one developer's connection, then verify the owner separately in APIM.
            returning = true;
            const fields = new URL(req.url, origin).searchParams;
            assert(!fields.has('error') && !fields.has('error_description'));
            for (let attempt = 0; attempt < 12 && !finished; attempt++) {
                if (await session.connected()) {
                    stop(true);
                    return res.end('Credential Manager connected. You can close this tab.');
                }
                await pause(2500);
            }
        } catch {
            // Do not expose OAuth errors, query parameters or login URLs.
        }
        stop(false);
        res.writeHead(400).end('Credential Manager did not confirm this connection. Restart the login command.');
    });

    function stop(success: boolean) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        server.close();
        if (success) console.log(label, 'connected. Verify the owner with the gateway check.');
        else {
            console.error(label, 'login failed or expired. Run the login command again.');
            process.exitCode = 1;
        }
    }
    server.once('error', () => stop(false));
    server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') return stop(false);
        host = '127.0.0.1:' + address.port;
        timer = setTimeout(() => stop(false), 10 * 60_000);
        console.log('Open once in the', label, 'browser profile within ten minutes.');
        console.log('http://' + host + start);
    });
}

if (import.meta.main) {
    main(process.argv[2] ?? '').catch(() => {
        console.error('Run node obo-login.mts alpha or beta as the pilot operator after provider setup.');
        process.exitCode = 1;
    });
}
