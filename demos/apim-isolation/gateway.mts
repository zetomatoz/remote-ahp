// APIM is the only process that talks to ACA on behalf of the two clients.
// This generator is run by the lab administrator once, before testing.
import { strict as assert } from 'node:assert';
import {
    aca,
    audience,
    endpoint,
    gateway,
    guid,
    profile,
    providers,
    request,
    tag,
    tenant,
    version
} from './lab.mts';

const [apiId, diskId, developer] = process.argv.slice(2);
assert(guid.test(apiId) && guid.test(diskId));
const cli = '04b07795-8ddb-461a-bbee-02f9e1bf7b46';
assert(developer === undefined || guid.test(developer));
const image = await aca('diskimages/' + diskId);
assert.equal(image.labels?.['remote-ahp'], tag);
assert.equal(image.status.state, 'Ready');
assert.equal(image.labels.name, (developer ? 'ahphost' : 'ahpdotnet') + tag);
const peers = developer
    ? [{ clientId: cli, principalId: developer }]
    : await Promise.all(
          ['alpha', 'beta'].map(async (name) => {
              const mi = await request(
                  providers +
                      'Microsoft.ManagedIdentity/userAssignedIdentities/' +
                      name +
                      '?api-version=2023-01-31'
              );
              assert.equal(mi.tags.remoteAhpPilot, tag);
              assert(guid.test(mi.properties.clientId) && guid.test(mi.properties.principalId));
              return mi.properties;
          })
      );
if (!developer) assert.notEqual(peers[0].principalId, peers[1].principalId);

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const value = (s: string) => '@(' + s + ')';
const test = (s: string) => xml(value(s));
const response = (code: number, body = '') => `<return-response>
    <set-status code="${code}" reason="Pilot"/>
    <set-header name="Cache-Control" exists-action="override"><value>no-store</value></set-header>
    ${body ? '<set-header name="Content-Type" exists-action="override"><value>application/json</value></set-header><set-body>' + xml(value(body)) + '</set-body>' : ''}
</return-response>`;
const reject = (condition: string, status: number) =>
    `<choose><when condition="${test(condition)}">${response(status)}</when></choose>`;
const ref = (key: string) => `((IResponse)context.Variables["${key}"])`;
const json = (key: string) => ref(key) + '.Body.As<JObject>(preserveContent:true)';
const status = (key: string) => ref(key) + '.StatusCode';
const owner = '(string)context.Variables["owner"]';
const id = '(string)context.Variables["sid"]';
const jwt = '((Jwt)context.Variables["jwt"])';
const baseUrl = endpoint + '/sandboxes';
const guidPattern = guid.source;
const send = (name: string, method: string, suffix: string, body?: object) => {
    const url = name === 'created' ? baseUrl + version : value(`"${baseUrl}/" + ${id} + "${suffix}${version}"`);
    // Construct every backend request from scratch. No caller URL, query, headers or body pass through.
    const payload =
        body &&
        JSON.stringify(body)
            .replaceAll('\\', '\\\\')
            .replaceAll('"', '\\"')
            .replaceAll('$OWNER', '" + ' + owner + ' + "')
            .replaceAll('$VERIFIER', '" + (string)context.Variables["verifier"] + "');
    return `<send-request mode="new" response-variable-name="${name}" timeout="10" ignore-error="false">
        <set-url>${xml(url)}</set-url><set-method>${method}</set-method>
        ${
            payload
                ? `<set-header name="Content-Type" exists-action="override"><value>application/json</value></set-header>
        <set-body>${xml(value('"' + payload + '"'))}</set-body>`
                : ''
        }
        <authentication-managed-identity resource="${audience}"/>
    </send-request>`;
};
const template = {
    ...profile,
    labels: { ...profile.labels, owner: '$OWNER', tenant },
    sourcesRef: { diskImage: { id: diskId, isPublic: false } },
    entrypoint: [developer ? '/bin/sleep' : '/usr/local/share/dotnet/dotnet'],
    cmd: developer ? ['3600'] : ['/opt/ahp/bin/Probe.dll', '--urls', 'http://0.0.0.0:8080']
};
const port = {
    port: 8080,
    protocol: 'Http',
    auth: {
        anonymous: false,
        entraId: { enabled: true, tenantIds: [tenant], objectIds: ['$OWNER'] }
    }
};
const op = (name: string) => test('context.Operation.Id == "' + name + '"');
const owned = (key: string) =>
    ['owner', 'tenant', 'remote-ahp']
        .map(
            (field, i) =>
                `(string)${json(key)}["labels"]["${field}"] != ${[owner, '"' + tenant + '"', '"' + tag + '"'][i]}`
        )
        .join(' || ');
const startHost = `
    <set-variable name="verifier" value="${test('context.Request.Headers.GetValueOrDefault("X-Host-Verifier","")')}"/>
    ${reject('((string)context.Variables["verifier"]).Length != 64 || !Regex.IsMatch((string)context.Variables["verifier"],"^[0-9a-f]{64}$")', 400)}
    ${reject('(string)' + json('vm') + '["state"] != "Running"', 409)}
    ${send('started', 'POST', '/executeShellCommand', { command: 'printf %s $VERIFIER | /opt/ahp/start' })}
    ${reject(status('started') + ' != 200 || (int)' + json('started') + '["exitCode"] != 0', 502)}
    ${response(202)}`;
const checkCommand = developer ? '/opt/ahp/status' : 'curl -fsS --max-time 3 http://127.0.0.1:8080/';
const ready = developer
    ? '(int)' + json('check') + '["exitCode"] != 0 || ((string)' + json('check') + '["stdout"]).Trim() != "ready"'
    : '(int)' +
      json('check') +
      '["exitCode"] != 0 || !Regex.IsMatch((string)' +
      json('check') +
      '["stdout"],"' +
      guidPattern +
      '")';
const policy = `<policies>
<inbound>
    <validate-azure-ad-token tenant-id="${tenant}" output-token-variable-name="jwt" failed-validation-httpcode="401">
        <client-application-ids>${peers.map((p) => '<application-id>' + p.clientId + '</application-id>').join('')}</client-application-ids>
        <audiences><audience>api://${apiId}</audience></audiences>
        <required-claims>
            <claim name="tid"><value>${tenant}</value></claim>
            ${developer ? '<claim name="scp" match="any" separator=" "><value>Sandbox.Use</value></claim>' : ''}
            <claim name="oid" match="any">${peers.map((p) => '<value>' + p.principalId + '</value>').join('')}</claim>
        </required-claims>
    </validate-azure-ad-token>
    <set-variable name="owner" value="${test(jwt + '.Claims.GetValueOrDefault("oid","")')}"/>
    ${reject('context.Request.Url.Query.Count != 0 || context.Request.Headers.ContainsKey("X-Owner") || (context.Request.Body != null && !String.IsNullOrEmpty(context.Request.Body.As<string>(preserveContent:true)))', 400)}
    <choose><when condition="${op('create')}">
        ${send('created', 'POST', '', template)}
        ${reject(status('created') + ' != 201', 502)}
        ${reject(owned('created') + ' || !Regex.IsMatch((string)' + json('created') + '["id"],"' + guidPattern + '")', 502)}
        ${response(201, 'new JObject(new JProperty("id",(string)' + json('created') + '["id"])).ToString()')}
    </when></choose>
    <set-variable name="sid" value="${test('context.Request.MatchedParameters["id"]')}"/>
    ${reject('!Regex.IsMatch(' + id + ',"' + guidPattern + '")', 400)}
    ${send('vm', 'GET', '')}
    ${reject(status('vm') + ' == 404', 404)}
    ${reject(status('vm') + ' != 200', 502)}
    ${reject('(string)' + json('vm') + '["id"] != ' + id + ' || ' + owned('vm'), 404)}
    ${reject('(string)' + json('vm') + '["sourcesRef"]["diskImage"]["id"] != "' + diskId + '"', 404)}
    <set-variable name="verified" value="@(true)"/>
</inbound>
<backend><base/></backend><outbound><base/></outbound>
<on-error><choose><when condition="${test('!context.Variables.ContainsKey("jwt")')}">${response(401)}</when><otherwise>${response(500)}</otherwise></choose></on-error>
</policies>`;

const activate = `
        ${reject('(string)' + json('vm') + '["state"] != "Running"', 409)}
        ${send('check', 'POST', '/executeShellCommand', { command: checkCommand })}
        ${reject(status('check') + ' != 200', 502)}
        ${reject(ready, 409)}
        ${send('opened', 'POST', '/ports/add', port)}
        ${reject(status('opened') + ' != 200', 502)}
        ${response(200, json('opened') + '.ToString()')}`;
const api = gateway + '/apis/pilot';
const put = (path: string, properties: object) =>
    request(api + path + '?api-version=2024-05-01', 'PUT', { properties });
const definition = {
    displayName: 'Isolated sandbox pilot',
    path: 'pilot',
    protocols: ['https'],
    subscriptionRequired: false
};
await put('', definition);
await put('/policies/policy', { format: 'xml', value: policy });
for (const [name, method, urlTemplate] of [
    ['create', 'POST', '/sandboxes'],
    ['show', 'GET', '/sandboxes/{id}'],
    ...(developer ? [['start', 'POST', '/sandboxes/{id}/start']] : []),
    ['activate', 'POST', '/sandboxes/{id}/activate'],
    ['remove', 'DELETE', '/sandboxes/{id}']
]) {
    await put('/operations/' + name, {
        displayName: name,
        method,
        urlTemplate,
        templateParameters: name === 'create' ? [] : [{ name: 'id', type: 'string', required: true }]
    });
    if (name !== 'create') {
        const body =
            name === 'start'
                ? startHost
                : name === 'activate'
                  ? activate
                  : name === 'show'
                    ? response(
                          200,
                          'new JObject(new JProperty("state",(string)' + json('vm') + '["state"])).ToString()'
                      )
                    : send('deleted', 'DELETE', '') + reject(status('deleted') + ' != 204', 502) + response(204);
        await put('/operations/' + name + '/policies/policy', {
            format: 'xml',
            value:
                '<policies><inbound><base/>' +
                reject('!context.Variables.ContainsKey("verified")', 403) +
                body +
                '</inbound><backend><base/></backend><outbound><base/></outbound><on-error><base/></on-error></policies>'
        });
    }
}
console.log('APIM policy deployed for', developer ? 'Azure CLI and Agent Host' : 'managed identities and probe');
