// Offline contract checks. Gateway policy execution still needs an operator-owned Azure DevOps test repo.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assembled } from './policy-fixture.mts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const template = read('main.bicep');
const policy = (name: 'webhook' | 'connection') => {
    const file = 'policies/' + name + '.xml';
    const text = read(file);
    assert.equal(text.split('__VERIFY_GIT__').length, 2);
    assert(template.includes("replace(loadTextContent('" + file + "'), '__VERIFY_GIT__', verify)"));
    return assembled(name);
};
const hook = policy('webhook');
const enrollment = policy('connection');
const foundry = assembled('foundryConnection');
const inference = assembled('inference');

function ordered(xml: string, ...steps: string[]) {
    let cursor = 0;
    for (const step of steps) {
        const position = xml.indexOf(step, cursor);
        assert(position >= 0, 'Missing or misplaced guard: ' + step);
        cursor = position + step.length;
    }
}

test('only the gateway can enroll on the Git provider and the optional delegated Foundry provider', () => {
    const provider = 'Microsoft.ApiManagement/service/authorizationProviders';
    const role = template.match(/^resource connectionRole [\s\S]*?^}/m)?.[0] ?? '';
    const actions = role.match(/actions:\s*\[([^\]]+)\]/)?.[1] ?? '';
    assert.deepEqual([...actions.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), [
        provider + '/read',
        provider + '/authorizations/read',
        provider + '/authorizations/write',
        provider + '/authorizations/getLoginLinks/action',
        provider + '/authorizations/confirmConsentCode/action',
        provider + '/authorizations/*/write'
    ].sort());
    const grants = [...template.matchAll(/^resource \w+ 'Microsoft\.Authorization\/roleAssignments@[\s\S]*?^}/gm)]
        .filter(([body]) => body.includes('connectionRole.name'));
    assert.equal(grants.length, 2);
    assert.match(grants[0][0], /^\s*scope: git\s*$/m);
    assert.match(grants[1][0], /^resource foundryEnrollment .* = if \(delegated\) \{/);
    assert.match(grants[1][0], /^\s*scope: foundryProvider\s*$/m);
    for (const [grant] of grants) assert.match(grant, /^\s*principalId: gateway\.identity\.principalId\s*$/m);
    assert.match(template, /^resource git 'Microsoft\.ApiManagement\/service\/authorizationProviders@[^']+' = \{\s*parent: gateway\s*name: 'remote-ahp-git'/m);
    const delegated = template.match(/^resource foundryProvider [\s\S]*?^}/m)?.[0] ?? '';
    ordered(delegated, '= if (delegated)', 'parent: gateway', "name: 'remote-ahp-foundry'",
        "identityProvider: 'aad'", 'tenantId: tenant().tenantId', 'clientId: foundryClientId',
        'clientSecret: foundryClientSecret', "resourceUri: 'api://${foundryApplicationId}'");
    assert.doesNotMatch(delegated, /gitClient|foundrySecretId|cognitiveservices\.azure\.com/);
});

test('both enrollment flows authorize only the caller’s connection and return no credential', () => {
    for (const [name, xml] of Object.entries({ git: enrollment, foundry })) {
        ordered(xml, '<inbound>', '<base />', 'name="connectionUri"',
            '/authorizationProviders/remote-ahp-' + name + '/authorizations/dev-" + (string)context.Variables["owner"]',
            '"' + name + '-confirm"', 'X-Consent-Code', 'A-Za-z0-9_.-]{8,256}', '/confirmConsentCode?',
            '"' + name + '-status"', '["status"] == "Connected"', '<get-authorization-context',
            '"connected"', '("' + name + 'Verified", false)',
            '"' + name + '-login"', '== 404', '"authorizationType":"OAuth2","oauth2grantType":"AuthorizationCode"',
            '/accessPolicies/{{ahp-apim-oid}}?', '"objectId":"{{ahp-apim-oid}}","tenantId":"{{ahp-tenant}}"',
            '/getLoginLinks?', '"postLoginRedirectUrl":"https://portal.azure.com/"',
            'https://authorization-manager.consent.azure-apim.net/redirect/apim/', 'https://{{ahp-login-host}}/login?data=',
            'url.StartsWith(global, StringComparison.Ordinal)', 'url.StartsWith(regional, StringComparison.Ordinal)',
            'no-store', 'new JProperty("loginLink"');
        assert.doesNotMatch(xml, /context\.Request\.(?:Body|Url|MatchedParameters)|<value>.*X-Consent-Code/);
        for (const response of xml.matchAll(/<return-response>([\s\S]*?)<\/return-response>/g)) {
            assert.doesNotMatch(response[1], /gitCredential|access_token|AccessToken|refreshToken|consentCode|\.Body\.As|clientSecret|\["(?:exchange|platform|assertion)"\]/i);
        }
    }
    assert.doesNotMatch(foundry, /remote-ahp-git|gitVerified|gitCredential|X-Owner|dev\.azure\.com/);
    assert.doesNotMatch(enrollment, /remote-ahp-foundry|foundryVerified|ahp-foundry-secret/);
});

test('the bearer belongs to the expected developer in this tenant at the moment of use', () => {
    for (const xml of [hook, enrollment]) {
        ordered(xml, 'provider-id="remote-ahp-git"', '"dev-" + (string)context.Variables["owner"]',
            'identity-type="managed"', 'https://dev.azure.com/{{ahp-org}}/_apis/connectionData?api-version=7.1-preview.1',
            '["authenticatedUser"]', '["authorizedUser"]', 'signedIn["id"] != (string)effective["id"]',
            'signedIn["subjectDescriptor"] != (string)effective["subjectDescriptor"]',
            '\\Aaad\\.', 'https://vssps.dev.azure.com/{{ahp-org}}/_apis/graph/users/', '["subject"]',
            'name="gitVerified"', '["subjectKind"] == "user"', '["origin"] == "aad"',
            '["descriptor"] == (string)context.Variables["subject"]', '["domain"], "{{ahp-tenant}}"',
            '["originId"], (string)context.Variables["owner"]');
        assert.doesNotMatch(xml, /profiles\/me|graph\/descriptors|profileId/);
        assert.equal((xml.match(/<get-authorization-context /g) ?? []).length, 1);
        assert.doesNotMatch(xml, /<(?:forward-request|trace|cache-|log-to-eventhub|send-one-way-request|set-backend-service)|mode="copy"/);
        for (const [, request] of xml.matchAll(/<send-request ([\s\S]+?)<\/send-request>/g)) {
            assert.match(request, /^mode="new"/);
            if (request.includes('AccessToken')) {
                assert.match(request, /<set-url>(?:@\(")?https:\/\/(?:dev\.azure\.com|vssps\.dev\.azure\.com)\/\{\{ahp-org\}\}\//);
                assert.match(request, /<set-method>GET<\/set-method>/);
                assert.doesNotMatch(request, /<set-body>/);
            }
        }
    }
});

test('a current group, sandbox, grant, repo path and proxy identity precede a noncached mutation', () => {
    ordered(hook, 'validate-azure-ad-token tenant-id="{{ahp-tenant}}"', '{{ahp-proxy-client}}', 'api://{{ahp-hook-api}}',
        'name="oid"><value>{{ahp-proxy-oid}}', 'remaining &lt;= 0', 'access == "write" ? 120 : 900',
        '["armSandboxGroupResourceId"], "{{ahp-group}}"', '["protocol"] != "http"', '["scheme"] != "https"',
        '["host"] != "dev.azure.com"', 'new Uri("{{ahp-repository}}").AbsolutePath',
        'repo + "/info/refs"', 'repo + "/git-upload-pack"', 'access == "write"', 'repo + "/git-receive-pack"',
        '"{{ahp-endpoint}}/sandboxes/"', '["id"] != (string)context.Variables["sandboxId"]',
        '["state"] != "Running"', '["tenant"] != "{{ahp-tenant}}"', '["remote-ahp"] != "enterprise-v1"',
        '["id"] != "{{ahp-disk}}"', '["identitySettings"]', '"None"', '"{{ahp-hook-url}}/" + access + "/"',
        '["defaultAction"] != "Deny"', '["endpoint"] != endpoint', '["failBehavior"] != "Deny"', '["labels"]["owner"]',
        '<get-authorization-context', '("gitVerified", false)', 'ToUnixTimeSeconds() &lt; long.Parse',
        'no-store', 'new JProperty("operation","Set")', 'new JProperty("name","Authorization")',
        'new JProperty("cacheTtlSeconds", 0)', '<on-error>', '{"decision":{"type":"Deny"},"cacheTtlSeconds":0}');
    assert.doesNotMatch(hook, /h\["owner"\]|context\.Request\.Headers|new JProperty\("type","(?:Allow|Rewrite)"\)/);
});

test('Foundry enrollment and every inference bind the validated middle-tier subject before exchanging', () => {
    for (const xml of [foundry, inference]) {
        ordered(xml, '"{{ahp-foundry-app}}" != "none"', 'provider-id="remote-ahp-foundry"',
            '"dev-" + (string)context.Variables["owner"]', 'context-variable-name="platform" identity-type="managed"',
            'ContainsKey("platform")', '!String.IsNullOrEmpty(((Authorization)context.Variables["platform"])?.AccessToken)',
            '<validate-azure-ad-token tenant-id="{{ahp-tenant}}"',
            'token-value=\'@(((Authorization)context.Variables["platform"]).AccessToken)\'',
            'output-token-variable-name="assertion"', '<application-id>{{ahp-foundry-client}}</application-id>',
            '<audience>api://{{ahp-foundry-app}}</audience>', 'name="ver"><value>1.0</value>',
            'name="tid"><value>{{ahp-tenant}}</value>', 'name="scp" match="any" separator=" "><value>Inference.Use</value>',
            '</validate-azure-ad-token>', 'String.Equals(((Jwt)context.Variables["assertion"]).Claims.GetValueOrDefault("oid",""),',
            '(string)context.Variables["owner"], StringComparison.OrdinalIgnoreCase)',
            'name="clientSecret" value="{{ahp-foundry-secret}}"', '<retry', '<send-request', '</retry>',
            'name="foundryVerified"', 'r == null || r.StatusCode != 200', 'return false;',
            'token["token_type"] == "Bearer"', '!String.IsNullOrWhiteSpace((string)token["access_token"])',
            'token["expires_in"] ?? 0L) &gt; 30L', '("foundryVerified", false)');
        assert.equal(xml.match(/<get-authorization-context /g)?.length, 1);
        assert.equal(xml.match(/name="foundryVerified"/g)?.length, 1);
        assert.doesNotMatch(xml, /remote-ahp-git|AsJwt|TryParseJwt|\.LastError|error_description|refresh_token|offline_access/);
        assert.doesNotMatch(xml, /<(?:forward-request|trace|cache-|log-to-eventhub|send-one-way-request|set-backend-service)|mode="copy"/);
        for (const [, request] of xml.matchAll(/<send-request ([\s\S]*?)<\/send-request>/g)) {
            assert.match(request, /^mode="new"/);
            if (!request.includes('response-variable-name="exchange"'))
                assert.doesNotMatch(request, /AccessToken|access_token|clientSecret|assertion|platform/);
        }
    }
});

test('retry at most one transient OBO failure within the ACA deadline, never an inference request', () => {
    for (const xml of [foundry, inference]) {
        const retries = [...xml.matchAll(/<retry ([\s\S]*?)<\/retry>/g)];
        assert.equal(retries.length, 1);
        const retry = retries[0][1];
        assert.equal(retry.match(/<send-request /g)?.length, 1);
        ordered(retry, '("exchange", null)',
            'return context.Elapsed.TotalMilliseconds &lt; 6000 &amp;&amp; (r == null || r.StatusCode &gt;= 500);',
            'count="1" interval="1"', 'mode="new" response-variable-name="exchange" timeout="2" ignore-error="true"',
            '<set-url>https://login.microsoftonline.com/{{ahp-tenant}}/oauth2/v2.0/token</set-url>',
            '<set-method>POST</set-method>', 'application/x-www-form-urlencoded',
            'client_id={{ahp-foundry-app}}', 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer',
            'requested_token_use=on_behalf_of', 'scope=https%3A%2F%2Fcognitiveservices.azure.com%2F.default',
            'client_secret=" + Uri.EscapeDataString((string)context.Variables["clientSecret"])',
            'assertion=" + Uri.EscapeDataString(((Authorization)context.Variables["platform"]).AccessToken)');
        assert.doesNotMatch(retry, /context\.Request|<get-authorization-context|services\.ai\.azure\.com|\/responses/);
    }
});

test('only the authenticated proxy gets a noncached bearer transform for a verified live sandbox', () => {
    ordered(inference, '<validate-azure-ad-token tenant-id="{{ahp-tenant}}"', '{{ahp-proxy-client}}',
        'api://{{ahp-hook-api}}', 'name="tid"><value>{{ahp-tenant}}', 'name="oid"><value>{{ahp-proxy-oid}}',
        '"{{ahp-foundry-app}}" == "none"', 'context.Request.Method != "POST"', 'context.Request.Url.Query.Count != 0',
        '["sandboxId"]', '["armSandboxGroupResourceId"], "{{ahp-group}}"', 'Regex.IsMatch(sid,',
        '["protocol"] != "http"', '["scheme"] != "https"', '["host"] != "{{ahp-foundry-account}}.services.ai.azure.com"',
        '["port"] != 443', '["method"] != "POST"', '["path"] != "/openai/v1/responses"',
        '"{{ahp-endpoint}}/sandboxes/"', '<set-method>GET</set-method>', 'name="owner"', 'result.StatusCode != 200',
        'vm["id"] != (string)context.Variables["sandboxId"]', '["state"] != "Running"', '["tenant"] != "{{ahp-tenant}}"',
        '["remote-ahp"] != "enterprise-v1"', '["id"] != "{{ahp-disk}}"', '["isPublic"] == true',
        '{{ahp-foundry-revision}}', '["identitySettings"]', '"None"', '["defaultAction"] != "Deny"',
        'count != 0', 'count != 2', 'count != 3', '["endpoint"] != "{{ahp-inference-url}}"',
        'return (string)vm["labels"]["owner"] ?? ""', '<get-authorization-context', '("foundryVerified", false)',
        'reason="Transform"', 'no-store', '["exchange"]', '["access_token"]', '"Remove"', '"api-key"', '"Set"',
        '"Authorization"', '"Bearer " + bearer', 'new JProperty("cacheTtlSeconds", 0)',
        '{"decision":{"type":"Deny"},"cacheTtlSeconds":0}', '<on-error>', '{"decision":{"type":"Deny"},"cacheTtlSeconds":0}');
    assert.equal(inference.match(/<send-request /g)?.length, 2);
    assert.equal(inference.match(/new JProperty\("value",/g)?.length, 1);
    assert.doesNotMatch(inference, /context\.Request\.(?:Headers|MatchedParameters)|[hr]\["owner"\]|"type","(?:Allow|Rewrite)"/);
    for (const [, response] of inference.matchAll(/<return-response>([\s\S]*?)<\/return-response>/g)) {
        assert.doesNotMatch(response, /clientSecret|AccessToken|assertion|\["platform"\]|context\.Request/);
        if (!response.includes('reason="Transform"')) assert.doesNotMatch(response, /access_token|Bearer/);
    }
});
