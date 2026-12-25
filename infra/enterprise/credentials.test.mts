// Offline contract checks. Gateway policy execution still needs an operator-owned Azure DevOps test repo.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const template = read('main.bicep');
const verification = read('policies/verify-git.xml');
const policy = (name: string) => {
    const file = 'policies/' + name + '.xml';
    const text = read(file);
    assert.equal(text.split('__VERIFY_GIT__').length, 2);
    assert(template.includes("replace(loadTextContent('" + file + "'), '__VERIFY_GIT__', verify)"));
    return text.replace('__VERIFY_GIT__', verification);
};
const hook = policy('webhook');
const enrollment = policy('connection');

function ordered(xml: string, ...steps: string[]) {
    let cursor = 0;
    for (const step of steps) {
        const position = xml.indexOf(step, cursor);
        assert(position >= 0, 'Missing or misplaced guard: ' + step);
        cursor = position + step.length;
    }
}

test('connection child writes are granted only to the gateway on the dedicated Git provider', () => {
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
    assert.equal(grants.length, 1);
    assert.match(grants[0][0], /^\s*scope: git\s*$/m);
    assert.match(grants[0][0], /^\s*principalId: gateway\.identity\.principalId\s*$/m);
    assert.match(template, /^resource git 'Microsoft\.ApiManagement\/service\/authorizationProviders@[^']+' = \{\s*parent: gateway\s*name: 'remote-ahp-git'/m);
});

test('the developer can only enroll their own connection and authorize the gateway identity', () => {
    ordered(enrollment, '<inbound>', '<base />', 'name="connectionUri"',
        '/authorizationProviders/remote-ahp-git/authorizations/dev-" + (string)context.Variables["owner"]',
        '"git-confirm"', 'X-Consent-Code', 'A-Za-z0-9_.-]{8,256}', '/confirmConsentCode?',
        '"git-status"', '["status"] == "Connected"', '<get-authorization-context', '"connected"', '("gitVerified", false)',
        '"git-login"', '== 404', '"authorizationType":"OAuth2","oauth2grantType":"AuthorizationCode"',
        '/accessPolicies/{{ahp-apim-oid}}?', '"objectId":"{{ahp-apim-oid}}","tenantId":"{{ahp-tenant}}"',
        '/getLoginLinks?', '"postLoginRedirectUrl":"https://portal.azure.com/"',
        'https://authorization-manager.consent.azure-apim.net/redirect/apim/', 'https://{{ahp-login-host}}/login?data=',
        'url.StartsWith(global, StringComparison.Ordinal)', 'url.StartsWith(regional, StringComparison.Ordinal)',
        'no-store', 'new JProperty("loginLink"');
    assert.doesNotMatch(enrollment, /context\.Request\.(?:Body|Url|MatchedParameters)|<value>.*X-Consent-Code/);
    for (const response of enrollment.matchAll(/<return-response>([\s\S]*?)<\/return-response>/g)) {
        assert.doesNotMatch(response[1], /gitCredential|AccessToken|refreshToken|consentCode|\.Body\.As/i);
    }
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
