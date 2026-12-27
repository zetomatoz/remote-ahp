// Contract checks for the documents deployed by main.bicep. These do not execute APIM.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assembled } from './policy-fixture.mts';

const read = (name:string) => readFileSync(new URL(name,import.meta.url),'utf8');
const bicep = read('main.bicep');
const common = read('policies/common.xml');
const workspace = read('policies/workspace.xml');
const operation = read('policies/sandbox.xml');
const sandbox = workspace + operation;

test('each fully assembled Consumption gateway policy fits the 16 KiB deployment limit', () => {
    assert.ok(bicep.includes("replace(loadTextContent('policies/common.xml'), '__WORKSPACE__', loadTextContent('policies/workspace.xml'))"));
    assert.ok(bicep.includes("assemble(workspacePolicy, identityCheck, inferenceCheck, 'true')"));
    assert.ok(bicep.includes("assemble(loadTextContent('policies/sandbox.xml'), identityCheck, inferenceCheck, 'true')"));
    assert.ok(bicep.includes("loadTextContent('policies/verify-delegation.inc')"));
    assert.ok(bicep.includes("replace(foundryConnection, '__VERIFY_GIT__', delegationCheck)"));
    assert.ok(bicep.includes("replace(loadTextContent('policies/inference.xml'), '__VERIFY_DELEGATION__', delegationCheck)"));
    assert.ok(bicep.includes("assemble(inferencePolicy, identityCheck, inferenceCheck, '\"\"')"));
    assert.ok(bicep.includes(`assemble(hookPolicy, identityCheck, inferenceCheck, '""')`));
    const documents = {
        api: assembled('common'),
        operation: assembled('sandbox'),
        enrollment: assembled('connection'),
        foundryEnrollment: assembled('foundryConnection'),
        inference: assembled('inference'),
        decision: assembled('webhook')
    };
    for (const [name, xml] of Object.entries(documents)) {
        assert.doesNotMatch(xml, /__[A-Z_]+__/);
        // The operation inherits the API's map. Never repeat the potentially large named value.
        assert.equal(xml.split('{{ahp-foundry-ids}}').length - 1, ['api', 'decision', 'inference'].includes(name) ? 1 : 0);
        assert.ok(Buffer.byteLength(xml.replaceAll('\n','\r\n')) <= 16 * 1024, name);
    }
    assert.ok(documents.api.indexOf('name="owner"') < documents.api.indexOf('name="owned"'));
    assert.ok(workspace.includes('name="verifiedWorkspace" value="@(true)"'));
    assert.ok(operation.includes('("verifiedWorkspace", false)'));
});

test('only the authenticated owner selects a Foundry identity. Legacy and stale creates fail before billing', () => {
    const api = assembled('common');
    const select = api.indexOf('ids[(string)context.Variables["owner"]]');
    const profile = api.indexOf('p["foundry"] = new JObject');
    const guard = api.indexOf('GetValueOrDefault("X-Expected-Foundry","") != model');
    const send = api.indexOf('<send-request');
    assert.ok(select > 0 && select < profile && profile < guard && guard < send);
    assert.match(api.slice(select, profile), /if \(identity != ""\)/);
    assert.ok(api.slice(profile, send).includes('id == "" ? "" : "{{ahp-foundry-account}}/{{ahp-foundry-deployment}}"'));
    assert.ok(api.slice(guard, send).includes('GetValueOrDefault("X-Expected-Foundry-Identity","") != id'));
    assert.ok(api.slice(guard, send).includes('code="409"'));
    assert.ok(api.includes('foreach (var item in ids.Properties())'));
    assert.ok(api.includes('new JProperty("lifecycle","None")'));
    assert.ok(api.includes('vm["labels"]["inference"] = "{{ahp-foundry-revision}}"'));
    assert.doesNotMatch(api.slice(send), /X-Expected-Foundry/);
});

test('the operator selects delegation and the approved application is bound to the profile and revision', () => {
    const api = assembled('common');
    const beforeCreate = api.slice(0,api.indexOf('<send-request'));
    assert.match(beforeCreate, /StartsWith\("foundry-"[\s\S]+?"\{\{ahp-foundry-app\}\}" == "none"[\s\S]+?code="403" reason="Delegation disabled"/);
    assert.ok(beforeCreate.includes('if ("{{ahp-foundry-app}}" != "none") { return "delegated/{{ahp-foundry-app}}"; }'));
    assert.ok(beforeCreate.includes('p["foundry"]["authentication"] = "delegated"'));
    assert.ok(beforeCreate.includes('p["foundry"]["applicationId"] = "{{ahp-foundry-app}}"'));
    assert.ok(beforeCreate.includes('else { p["foundry"]["identityResourceId"] = identity; }'));
    assert.ok(beforeCreate.includes('GetValueOrDefault("X-Expected-Foundry-Identity","") != id'));
    assert.doesNotMatch(api, /ahp-foundry-secret|access_token|client_secret|<get-authorization-context/);
    assert.match(bicep, /'ahp-foundry-revision': delegated \? uniqueString\(tenant\(\).tenantId, foundryApplicationId, foundryClientId, foundryAccount, foundryDeployment\)/);
    assert.ok(bicep.includes('empty(owners) && !empty(foundryClientSecret)'));
    assert.ok(bicep.includes('foundryApplicationId != foundryClientId'));
    assert.ok(bicep.includes('!contains(reserved, foundryApplicationId) && !contains(reserved, foundryClientId)'));
});

test('Git close preserves the optional account-only Responses transform and both readbacks check the complete grant', () => {
    const xml = assembled('sandbox');
    const close = xml.indexOf('if (context.Operation.Id == "close") { break; }');
    const model = xml.indexOf('var model = JObject.Parse');
    assert.ok(close > 0 && model > close && model < xml.indexOf('return policy.ToString()'));
    assert.ok(xml.slice(close, model).includes('if (inferenceId != "")'));
    const body = xml.slice(model).match(/JObject\.Parse\(@"([\s\S]*?)"\);/)![1];
    const rule = JSON.parse(body.replaceAll("'", '"'));
    assert.deepEqual(rule, {
        name:'foundry-responses',
        match:{scheme:'https',host:'{{ahp-foundry-account}}.services.ai.azure.com',path:'/openai/v1/responses',normalizePath:true,methods:['POST']},
        action:{type:'Transform',headers:[
            {name:'api-key',operation:'Remove'},
            {name:'Authorization',operation:'Set',valueRef:{managedIdentityRef:{
                type:'UserAssigned',resource:'https://cognitiveservices.azure.com',format:'Bearer {value}'
            }}}
        ]}
    });
    assert.ok(xml.includes('["managedIdentityRef"]["identityResourceId"] = inferenceId'));
    const hook = assembled('webhook');
    assert.ok(hook.includes('ids[(string)vm["labels"]["owner"]]'));
    for (const doc of [xml,hook]) {
        for (const guard of ['identities.Count != ids.Count + 1','matches != 1','setting["lifecycle"], "None"',
            '["inference"] ?? "none"', 'rules.Count != count + (inferenceId == "" ? 0 : 1)',
            'model["hookRef"] != null', 'new JArray("POST")', '"/openai/v1/responses"', 'action["forwardProxy"] != null',
            'headers.Count != 2', '["secretRef"] != null','binding["identityResourceId"], inferenceId',
            'binding["resource"] != "https://cognitiveservices.azure.com"', 'i &lt; count']) assert.ok(doc.includes(guard),guard);
    }
    assert.ok(hook.indexOf('binding["identityResourceId"]') < hook.indexOf('<get-authorization-context'));
});

test('delegation replaces the static transform with a fail-closed proxy hook even after Git closes', () => {
    const xml = assembled('sandbox');
    const hookJson = xml.match(/var hook = JObject\.Parse\(@"([\s\S]*?)"\);/)![1];
    assert.deepEqual(JSON.parse(hookJson.replaceAll("'", '"')), {
        failBehavior: 'Deny', timeoutMs: 5000,
        authHeaders: [{ name: 'Authorization', operation: 'Set', valueRef: { managedIdentityRef: {
            type: 'UserAssigned', identityResourceId: '{{ahp-proxy-id}}', resource: 'api://{{ahp-hook-api}}',
            format: 'Bearer {value}'
        } } }]
    });
    const close = xml.indexOf('if (context.Operation.Id == "close") { break; }');
    const route = xml.slice(close, xml.indexOf('return policy.ToString()'));
    assert.match(route, /"hookRef",hook\.DeepClone\(\)[\s\S]*if \("\{\{ahp-foundry-app\}\}" != "none"\) \{\s*model\.Remove\("action"\);\s*hook\["endpoint"\] = "\{\{ahp-inference-url\}\}";\s*hook\["timeoutMs"\] = 10000;\s*model\["hookRef"\] = hook;\s*\} else \{/);
    assert.doesNotMatch(route, /AccessToken|secretRef|clientSecret|context\.Request/);
    for (const doc of [xml, assembled('webhook'), assembled('inference')]) {
        assert.ok(doc.includes('!JToken.DeepEquals(target["methods"], new JArray("POST"))'));
        const start = doc.indexOf('var h = model["hookRef"]');
        assert.ok(start > 0);
        const guard = doc.slice(start, doc.indexOf('if (model["hookRef"] != null',start));
        for (const field of ['action != null','h["endpoint"] != "{{ahp-inference-url}}"',
            'h["failBehavior"] != "Deny"', 'h["timeoutMs"] != 10000', 'h["routingMode"]',
            'h["requestHeaders"])?.Count &gt; 0', 'h["authHeaders"]).Count != 1',
            'a["name"], "Authorization"', 'a["operation"] != "Set"', 'a["value"] != null',
            '["secretRef"] != null', 'm["type"] != "UserAssigned"', 'm["resource"] != "api://{{ahp-hook-api}}"',
            'm["format"] != "Bearer {value}"', 'm["identityResourceId"], "{{ahp-proxy-id}}"'])
            assert.ok(guard.includes(field),field);
        assert.ok(guard.includes(doc === xml ? 'return true;' : 'return "";'));
    }
});

test('the gateway only exposes the supported provisioning routes and binds each named value', () => {
    const operations = [...bicep.matchAll(/\{ id: '([^']+)', method: '([^']+)', url: '([^']+)' \}/g)];
    const routes = Object.fromEntries(operations.map(([,id,method,path])=>[id,method+' '+path]));
    assert.equal(operations.length,17);
    assert.deepEqual(routes,{
        profile:'GET /profile',create:'POST /sandboxes',recover:'GET /requests/{requestId}',
        show:'GET /sandboxes/{id}',remove:'DELETE /sandboxes/{id}',checkout:'POST /sandboxes/{id}/checkout',
        start:'POST /sandboxes/{id}/start',activate:'POST /sandboxes/{id}/activate',
        read:'POST /sandboxes/{id}/git/read',write:'POST /sandboxes/{id}/git/write',close:'POST /sandboxes/{id}/git/close',
        'git-status':'GET /git','git-login':'POST /git/login','git-confirm':'POST /git/confirm',
        'foundry-status':'GET /foundry','foundry-login':'POST /foundry/login','foundry-confirm':'POST /foundry/confirm'
    });
    const conditional = bicep.match(/var operations = concat\(\[[\s\S]*?\], delegated \? \[([\s\S]*?)\] : \[\]\)/)?.[1] ?? '';
    assert.deepEqual([...conditional.matchAll(/\{ id: '([^']+)'/g)].map(m => m[1]),
        ['foundry-status','foundry-login','foundry-confirm']);
    assert.ok(bicep.includes("startsWith(op.id, 'foundry-') ? foundryEnrollmentPolicy : provisioningPolicy"));
    assert.match(bicep, /^resource inference .* = if \(delegated\) \{\s*parent: hooks\s*name: 'inference'[\s\S]*?method: 'POST'\s*urlTemplate: '\/foundry'\s*templateParameters: \[\]/m);
    assert.match(bicep, /^resource inferenceDecision .* = if \(delegated\) \{\s*parent: inference/m);
    const xml = [assembled('common'),assembled('sandbox'),assembled('connection'),assembled('webhook'),
        assembled('foundryConnection'),assembled('inference')].join('\n');
    const settings = bicep.match(/^var settings = \{[\s\S]*?^}/m)?.[0] ?? '';
    for (const [,key] of xml.matchAll(/\{\{(ahp-[a-z-]+)\}\}/g)) {
        if (key === 'ahp-foundry-secret') continue;
        assert.ok(settings.includes("'" + key + "':") && bicep.includes("'" + key + "'\n"),key);
    }
    const namedSecret = bicep.match(/^resource foundrySecret [\s\S]*?^}/m)?.[0] ?? '';
    assert.match(namedSecret, /= if \(delegated\)[\s\S]*name: 'ahp-foundry-secret'/);
    assert.match(namedSecret, /secret: true\s*keyVault: \{ secretIdentifier: foundrySecretId \}/);
    assert.doesNotMatch(settings, /ahp-foundry-secret|foundrySecretId|ClientSecret/);
    assert.doesNotMatch(xml, /gitClientSecret|foundryClientSecret|foundrySecretId/);
    assert.match(bicep, /@secure\(\)\s*param foundryClientSecret string/);
    assert.ok(bicep.includes('@secure()') && bicep.includes('scope: group') && bicep.includes('scope: git'));
    assert.ok(!bicep.includes('serviceUrl:'));
});

test('an approved client, delegated user role and owner binding protect sandbox operations', () => {
    for (const value of ['<validate-azure-ad-token','{{ahp-cli}}','{{ahp-editor}}','api://{{ahp-api}}',
        'name="tid"', 'name="scp"','Sandbox.Use','name="roles"', 'Sandbox.Developer','GetValueOrDefault("oid"',
        'X-Expected-Owner','X-Owner','context.Request.Url.Query.Count','context.Request.Body']) {
        assert.ok(common.includes(value),value);
    }
    assert.match(sandbox, /<inbound>\s*<base \/>/);
    const [creation, actions] = sandbox.split('name="owned"');
    assert.ok(creation.includes('vm["labels"]["owner"] = (string)context.Variables["owner"]'));
    assert.ok(creation.includes('vm["labels"]["request"] = (string)context.Variables["requestId"]'));
    assert.ok(!/DELETE|executeShellCommand|egresspolicy|ports\/add/.test(creation));
    const guard = actions.slice(0,actions.indexOf('return id;'));
    for (const check of ['id != expected','labels["owner"]','labels["request"]','labels["tenant"]',
        'labels["remote-ahp"]','["diskImage"]["id"]','["value"]).Count != 1','nextLink']) assert.ok(guard.includes(check),check);
    assert.ok(actions.indexOf('Workspace not found') < actions.indexOf('<set-method>DELETE</set-method>'));
    assert.ok(!/mode="copy"|context\.Request\.Body|<forward-request|<trace|secretRef|AccessToken/.test(sandbox));
    for (const [,send] of sandbox.matchAll(/<send-request ([\s\S]*?)<\/send-request>/g)) {
        assert.ok(send.startsWith('mode="new"'));
        assert.ok(send.includes('resource="https://management.azuredevcompute.io"'));
        assert.ok(!send.includes('context.Request.'));
    }
});

test('the image and gateway agree on closed startup, bounded grants, fixed commands and user-only ingress',()=>{
    for (const control of ["'ports':[]","'lifecycle':'None'","'defaultAction':'Deny'","'trafficInspection':'Full'",
        "'deleteIntervalInSeconds':3600","'isPublic':false","'failBehavior':'Deny'",'120 : 900',
        'JToken.DeepEquals','"effective"','/opt/ahp/checkout ', 'X-Host-Verifier', '[a-f0-9]{64}',
        'printf %s ', '/opt/ahp/start','/opt/ahp/status',"'port':8080","'anonymous':false","'tenantIds':['{{ahp-tenant}}']",
        '["objectIds"] = new JArray((string)context.Variables["owner"])']) assert.ok(sandbox.includes(control),control);
    assert.ok(read('image/start.sh').includes('--idle-timeout 3600'));
    assert.ok(read('image/start.sh').includes('test -f /run/ahp-checkout/ready'));
    assert.ok(sandbox.indexOf('Unexpected egress policy') < sandbox.indexOf('/executeShellCommand'));
    assert.ok(sandbox.indexOf('Guest setup failed') < sandbox.indexOf('/ports/add'));
    assert.ok(!sandbox.includes('X-Host-Key'));
});
