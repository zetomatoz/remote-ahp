// Authorized test OAuth issuer only. No interactive developer login or OAuth tokens from Azure CLI.
import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { guid, service } from './lab.mts';
import { checkGateway, createConnection } from './hook-manager.mts';

await checkGateway();
const owner = randomUUID();
const secret = () => randomBytes(32).toString('hex');
const consent = secret();
const clientSecret = secret();
const server = JSON.parse(
    execFileSync(
        process.execPath,
        [fileURLToPath(new URL('hook-fixture.mts', import.meta.url)), 'create', owner],
        {
            encoding: 'utf8',
            input: JSON.stringify({ consent, clientSecret }),
            stdio: ['pipe', 'pipe', 'inherit']
        }
    )
);
assert(
    guid.test(server.id) &&
        server.host === server.id + '--8080.eastus2.adcproxy.io' &&
        server.developerOid === owner
);
console.log(JSON.stringify({ owner, id: server.id, commit: server.commit }));
const origin = 'https://' + server.host;
const done = 'https://' + service + '.azure-api.net/pilot/done';
await createConnection(
    owner,
    {
        clientId: service,
        clientSecret,
        scopes: 'Git.Access offline_access',
        authorizationUrl: origin + '/oauth/authorize',
        tokenUrl: origin + '/oauth/token',
        refreshUrl: origin + '/oauth/token'
    },
    false
);

try {
    const { authorizeTestUser } = await import('./hook-consent.mts');
    await authorizeTestUser(owner, origin, done, consent);
} catch {
    throw Error('Synthetic authorization-code flow failed. Revoke this fixture before retrying.');
}
