// Only the dedicated APIM client receives a short-lived application password.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { guid, tag, tenant } from './lab.mts';
import {
    callback,
    checkAccess,
    checkGateway,
    createConnection,
    login,
    provider,
    control,
    connected,
    connection
} from './hook-manager.mts';

const [mode, owner] = process.argv.slice(2);
const state = JSON.parse(readFileSync('tests/results/hook-entra-' + tag + '.json', 'utf8'));
assert(
    ['setup', 'login', 'confirm'].includes(mode) &&
        guid.test(owner) &&
        owner === state.owner &&
        state.sub === process.env.sub &&
        state.run === tag &&
        state.tenant === tenant
);
const { client, fixture, scopeId } = state;
assert([client.appId, client.id, fixture.id, fixture.appId, scopeId].every((id) => guid.test(id)));
await checkGateway();
const token = execFileSync(
    'az',
    [
        'account',
        'get-access-token',
        '--subscription',
        state.sub,
        '--resource-type',
        'ms-graph',
        '--query',
        'accessToken',
        '-o',
        'tsv'
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
).trim();
const graph = async (id: string, password = false) => {
    const url = 'https://graph.microsoft.com/v1.0/applications/' + id;
    const response = await fetch(url + (password ? '/addPassword' : ''), {
        method: password ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: password
            ? JSON.stringify({
                  passwordCredential: {
                      displayName: 'pilot-' + tag,
                      endDateTime: new Date(Date.now() + 3 * 3600000).toISOString()
                  }
              })
            : undefined
    });
    if (!response.ok) throw Error('Graph operation failed ' + response.status);
    return (await response.json()) as any;
};
const c = await graph(client.id);
const f = await graph(fixture.id);
assert(
    c.appId === client.appId &&
        f.appId === fixture.appId &&
        [c, f].every((x) => x.displayName.endsWith(tag) && x.signInAudience === 'AzureADMyOrg')
);
assert(c.web.redirectUris.length === 1 && c.web.redirectUris[0] === callback);
assert(
    c.requiredResourceAccess.length === 1 &&
        c.requiredResourceAccess[0].resourceAppId === f.appId &&
        c.requiredResourceAccess[0].resourceAccess.length === 1 &&
        c.requiredResourceAccess[0].resourceAccess[0].id === scopeId
);
assert(
    f.identifierUris.length === 1 &&
        f.identifierUris[0] === 'api://' + f.appId &&
        f.api.oauth2PermissionScopes.length === 1 &&
        f.api.oauth2PermissionScopes[0].id === scopeId &&
        f.api.oauth2PermissionScopes[0].value === 'Git.Access' &&
        !f.requiredResourceAccess.length
);
if (mode === 'setup') {
    await control(provider(owner), 'GET', undefined, [404]);
    assert(!c.passwordCredentials.length);
    const password = await graph(c.id, true);
    assert(password.secretText);
    await createConnection(
        owner,
        {
            clientId: c.appId,
            clientSecret: password.secretText,
            tenantId: tenant,
            resourceUri: 'api://' + f.appId
        },
        true
    );
    console.log('Disposable Entra connection configured. Personal consent required.');
} else {
    await checkAccess(owner);
    const p = (await control(provider(owner))).properties;
    const auth = p.oauth2.grantTypes.authorizationCode;
    assert(
        p.identityProvider === 'aad' &&
            auth.clientId === c.appId &&
            auth.resourceUri === 'api://' + f.appId &&
            auth.tenantId === tenant &&
            p.oauth2.redirectUrl === callback
    );
    if (mode === 'confirm') {
        assert(!process.stdin.isTTY, 'Pipe the single-use APIM consent code through stdin.');
        const consentCode = readFileSync(0, 'utf8').trim();
        assert(/^[\w.-]{8,256}$/.test(consentCode));
        await control(connection(owner) + '/confirmConsentCode', 'POST', { consentCode });
        assert(await connected(owner));
        console.log('Personal connection confirmed.');
        process.exit(0);
    }
    const url = await login(owner, 'https://portal.azure.com/');
    const nonce = '/' + randomBytes(24).toString('hex');
    const server = createServer((req, res) => {
        if (
            req.url !== nonce ||
            req.method !== 'GET' ||
            req.headers.host !== '127.0.0.1:' + req.socket.localPort
        ) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(302, {
            Location: url.href,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer'
        }).end();
        server.close();
    });
    server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        assert(address && typeof address === 'object');
        console.log('http://127.0.0.1:' + address.port + nonce);
    });
    setTimeout(() => server.close(), 120000).unref();
}
