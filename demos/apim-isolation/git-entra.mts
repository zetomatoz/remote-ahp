// Isolated Git audience. Only the synthetic repository behind this gateway can use the test token.
// The dedicated API has no backend by default. Establish the backend only after stripping Authorization.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { aca, endpoint, gateway, guid, request, service, tag, tenant, version } from './lab.mts';
import { path, userSecret } from './git-policy.mts';

const [mode, fixture, appId, owner] = process.argv.slice(2);
const cli = '04b07795-8ddb-461a-bbee-02f9e1bf7b46';
assert(['deploy', 'authorize', 'revoke'].includes(mode) && [appId, fixture, owner].every((id) => guid.test(id)));
assert(appId !== process.env.apiId);
const secretPath = endpoint + '/secrets/' + userSecret(tag, fixture);
const api = gateway + '/apis/fixture';
const origin = 'https://' + service + '.azure-api.net/fixture';
const remote = origin + path + '/info/refs?service=git-upload-pack';
const az = (...args: string[]) => {
    try {
        return JSON.parse(
            execFileSync('az', [...args, '-o', 'json'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 30000
            })
        );
    } catch {
        throw Error('Failed Azure CLI operation for the dedicated fixture API.');
    }
};
const azUser = () => {
    const a = az('account', 'show');
    assert(
        a.id === process.env.sub &&
            a.tenantId === tenant &&
            a.environmentName === 'AzureCloud' &&
            a.user.type === 'user'
    );
    assert.equal(az('ad', 'signed-in-user', 'show', '--query', 'id'), owner);
};
if (mode === 'revoke') {
    await request(secretPath + version, 'DELETE', undefined, [204, 404]);
    await request(secretPath + '/keys' + version, 'GET', undefined, [404]);
    console.log('Removed the delegated fixture secret');
} else {
    azUser();
    const app = az('ad', 'app', 'show', '--id', appId);
    assert(
        app.displayName === 'ahp-git-' + tag &&
            app.signInAudience === 'AzureADMyOrg' &&
            app.identifierUris.length === 1 &&
            app.identifierUris[0] === 'api://' + appId &&
            app.api.oauth2PermissionScopes.length === 1 &&
            app.api.oauth2PermissionScopes[0].value === 'Fixture.Git' &&
            !app.requiredResourceAccess.length &&
            !app.passwordCredentials.length &&
            !app.keyCredentials.length
    );
    const backend = await aca('sandboxes/' + fixture);
    assert(
        backend.id === fixture &&
            backend.labels.role === 'git-fixture' &&
            backend.labels['remote-ahp'] === tag &&
            backend.labels.tenant === tenant &&
            backend.labels.owner === owner &&
            backend.state === 'Running'
    );
    const url = 'https://' + fixture + '--8080.eastus2.adcproxy.io';
    assert.equal(backend.ports[0].url, url);
    if (mode === 'deploy') {
        const put = (suffix: string, properties: object) =>
            request(api + suffix + '?api-version=2024-05-01', 'PUT', { properties });
        await put('', {
            displayName: 'Isolated Git fixture',
            path: 'fixture',
            protocols: ['https'],
            subscriptionRequired: false
        });
        const policy = `<policies><inbound>
          <validate-azure-ad-token tenant-id="${tenant}" output-token-variable-name="user" failed-validation-httpcode="401">
            <client-application-ids><application-id>${cli}</application-id></client-application-ids>
            <audiences><audience>api://${appId}</audience></audiences>
            <required-claims>
              <claim name="tid"><value>${tenant}</value></claim>
              <claim name="oid"><value>${owner}</value></claim>
              <claim name="scp" match="any" separator=" "><value>Fixture.Git</value></claim>
            </required-claims>
          </validate-azure-ad-token>
          <set-header name="Authorization" exists-action="delete"/>
          <set-header name="Cookie" exists-action="delete"/>
          <choose><when condition='@(context.Request.Headers.ContainsKey("Authorization"))'>
              <return-response><set-status code="500" reason="Credential removal failed"/></return-response>
          </when></choose>
          <set-backend-service base-url="${url}"/>
        </inbound><backend><forward-request follow-redirects="false" timeout="20"/></backend>
        <outbound><set-header name="Cache-Control" exists-action="override"><value>no-store</value></set-header></outbound>
        <on-error><choose><when condition='@(!context.Variables.ContainsKey("user"))'>
            <return-response><set-status code="401" reason="Unauthorized"/></return-response>
        </when><otherwise><return-response><set-status code="502" reason="Backend failed"/></return-response></otherwise></choose></on-error></policies>`;
        await put('/policies/policy', { format: 'xml', value: policy });
        for (const [name, method, suffix] of [
            ['refs', 'GET', 'info/refs'],
            ['upload', 'POST', 'git-upload-pack'],
            ['receive', 'POST', 'git-receive-pack']
        ]) {
            await put('/operations/' + name, { displayName: name, method, urlTemplate: path + '/' + suffix });
        }
        console.log('Published the fixture-only Entra gate.');
    } else {
        await request(secretPath + '/keys' + version, 'GET', undefined, [404]);
        const denied = await fetch(remote, { redirect: 'error', signal: AbortSignal.timeout(20000) });
        assert.equal(denied.status, 401);
        const token = az(
            'account',
            'get-access-token',
            '--scope',
            'api://' + appId + '/Fixture.Git',
            '--subscription',
            process.env.sub!
        );
        azUser();
        assert(
            token.tenant === tenant &&
                token.subscription === process.env.sub &&
                token.tokenType === 'Bearer' &&
                token.expires_on * 1000 > Date.now() + 180000 &&
                token.accessToken
        );
        const accepted = await fetch(remote, {
            redirect: 'error',
            signal: AbortSignal.timeout(20000),
            headers: { Authorization: 'Bearer ' + token.accessToken }
        });
        assert(
            accepted.status === 403 && (await accepted.text()) === 'pilot-denied',
            'Expected authenticated APIM request without the separate fixture credential to be refused by the Git server'
        );
        try {
            await request(secretPath + version, 'PUT', { values: { user: token.accessToken } }, [200, 201]);
        } catch {
            throw Error('Dedicated credential write failed. Reconcile and remove the lab secret.');
        } finally {
            token.accessToken = undefined;
        }
        assert.deepEqual((await request(secretPath + '/keys' + version)).keys, ['user']);
        console.log(
            'Anonymous gate 401. Entra accepted, backend requires separate fixture proof. Credential stored for test.'
        );
    }
}
