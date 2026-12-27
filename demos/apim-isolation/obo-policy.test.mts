import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { oboCheckXml, oboXml, type OboGrant } from './obo-policy.mts';

const grant: OboGrant = {
    groupId: '/subscriptions/' + randomUUID() + '/resourceGroups/test/providers/Microsoft.App/sandboxGroups/pilot',
    tenant: randomUUID(),
    sandbox: randomUUID(),
    account: 'testfoundry',
    owner: randomUUID(),
    client: randomUUID(),
    principal: randomUUID(),
    audience: randomUUID(),
    middleTierId: randomUUID(),
    authorizationClientId: randomUUID(),
    providerId: 'pilot',
    connectionId: 'developer-' + randomUUID(),
    deadline: Date.now() + 600_000,
    evidenceAccount: 'ahpoboaaaabbbbcccc'
};
const operator = { oid: randomUUID(), client: randomUUID(), audience: grant.audience, scope: 'Pilot.Check' };

function ordered(xml: string, ...parts: string[]) {
    let offset = 0;
    for (const part of parts) {
        const index = xml.indexOf(part, offset);
        assert(index >= 0, 'Expected policy fragment in order: ' + part);
        offset = index + part.length;
    }
}

test('the fixed ACA operation authenticates the proxy and destination before any redemption', () => {
    const xml = oboXml(grant);
    ordered(xml, '<validate-azure-ad-token', grant.tenant, grant.client, 'api://' + grant.audience,
        'name="tid"', grant.tenant, 'name="oid"', grant.principal, 'context.Request.Method == "POST"',
        'Query.Count == 0', 'armSandboxGroupResourceId', grant.groupId, 'sandboxId', grant.sandbox,
        '["protocol"] == "http"', '["scheme"] == "https"', grant.account + '.services.ai.azure.com',
        '== 443', '["method"] == "POST"', '["path"] == "/openai/v1/responses"', String(grant.deadline),
        '<get-authorization-context', grant.providerId, grant.connectionId);
    assert(!xml.includes(operator.oid));
    assert(!xml.includes('MatchedParameters'));
    assert(!/<(forward-request|cache-|trace|set-backend-service|log-to-eventhub)/.test(xml));
    assert(Buffer.byteLength(xml) < 16384);
});

test('wrong connection still has to prove the pinned owner before OBO', () => {
    const wrong = { ...grant, connectionId: 'other-' + randomUUID() };
    for (const xml of [oboXml(wrong), oboCheckXml(wrong, operator)]) {
        ordered(xml, 'authorization-id="' + wrong.connectionId + '"', '<validate-azure-ad-token',
            'token-value=', '["platform"]).AccessToken', grant.authorizationClientId,
            'api://' + grant.middleTierId, 'name="ver"', '1.0', 'name="tid"', grant.tenant,
            'name="scp"', 'Inference.Use', '["assertion"]', 'GetValueOrDefault("oid","")', 'context.Variables["owner"]',
            '{{obo-secret}}', '<retry', 'context.Elapsed.TotalMilliseconds &lt; 6000', 'r.StatusCode &gt;= 500', '<send-request mode="new"',
            'https://login.microsoftonline.com/' + grant.tenant + '/oauth2/v2.0/token',
            'application/x-www-form-urlencoded', 'client_id=' + grant.middleTierId,
            'requested_token_use=on_behalf_of', encodeURIComponent('https://cognitiveservices.azure.com/.default'),
            'client_secret=', 'Uri.EscapeDataString', 'assertion=', 'Uri.EscapeDataString', '["platform"]).AccessToken',
            'r.StatusCode != 200', 'token_type', 'access_token', 'expires_in', String(grant.deadline));
        assert(!/AsJwt|TryParseJwt|offline_access|refresh_token|error_description|LastError/.test(xml));
        assert(!xml.includes(grant.connectionId));
    }
});

test('evidence is mandatory when configured and contains only sandbox and sanitized timing fields', () => {
    const xml = oboXml(grant);
    ordered(xml, '== "complete"', 'mode="new" response-variable-name="stored" timeout="1"',
        'https://' + grant.evidenceAccount + '.blob.core.windows.net/evidence/', 'context.RequestId',
        '<set-method>PUT', 'If-None-Match', 'new JProperty("sandbox","' + grant.sandbox,
        'serverTime', 'assertionIat', 'assertionExp', 'expiresIn', 'extExpiresIn',
        'authentication-managed-identity resource="https://storage.azure.com/"',
        '["stored"]).StatusCode != 201', '"type":"Deny"', String(grant.deadline),
        '"Remove"', '"api-key"', '"Set"', '"Authorization"', '"Bearer " + (string)result["access_token"]',
        '"cacheTtlSeconds", 0', '"type","Transform"', '<on-error>', '"type":"Deny"');
    const record = xml.split('response-variable-name="stored"')[1].split('</send-request>')[0];
    assert(!/access_token|secret|credential|ownerMatch|Authorization|context.Request\./i.test(record));
    assert(!record.includes(grant.owner));
    assert(!oboXml({ ...grant, evidenceAccount: undefined }).includes('blob.core.windows.net'));
});

test('operator check requires its own delegated identity and emits only status, error code and timing', () => {
    const xml = oboCheckXml(grant, operator);
    ordered(xml, 'caller', operator.client, 'api://' + operator.audience, 'name="oid"', operator.oid,
        'name="scp"', operator.scope, 'context.Request.Method == "POST"', 'Query.Count == 0',
        'String.IsNullOrEmpty(context.Request.Body', '<get-authorization-context', '["owner"]',
        '<send-request', '["ownerMatch"]', '<return-response>', 'no-store', 'status', 'stage', 'ownerMatch', 'aadsts',
        'assertionIat', 'assertionExp', 'expiresIn', 'extExpiresIn', 'error_codes', '<on-error>', '401');
    assert(!/Transform|blob.core.windows.net|armSandboxGroupResourceId|sandboxId/.test(xml));
    assert(!xml.includes(grant.principal));
    for (const [response] of xml.matchAll(/<return-response>[^]*?<\/return-response>/g))
        assert(!/AccessToken|access_token|credential|secret|Authorization|Bearer|error_description/i.test(response));
});

test('revocation strips all connection, exchange and transform operations even after expiry', () => {
    const expired = { ...grant, revoked: true, deadline: Date.now() - 1000 };
    for (const xml of [oboXml(expired), oboCheckXml(expired, operator)]) {
        assert(xml.includes('value="revoked"'));
        assert(!/obo-secret|get-authorization-context|send-request|Transform|blob.core.windows.net/.test(xml));
    }
});

test('malformed pilot settings cannot expand the trusted operation', () => {
    for (const bad of [
        { account: 'foundry.evil' }, { account: undefined }, { groupId: grant.groupId + '/other' },
        { sandbox: '*'}, { owner: grant.principal }, { audience: 'subscription' }, { middleTierId: grant.audience },
        { authorizationClientId: grant.middleTierId }, { providerId: '{{untrusted}}' }, { connectionId: 'a/b' },
        { deadline: Date.now() - 1 }, { deadline: Date.now() + 86_400_000 },
        { evidenceAccount: 'externalstorage' }, { evidenceAccount: grant.evidenceAccount + '.elsewhere' }
    ]) assert.throws(() => oboXml({ ...grant, ...bad } as OboGrant));
    assert.throws(() => oboCheckXml(grant, { ...operator, scope: '</value>' }));
});
