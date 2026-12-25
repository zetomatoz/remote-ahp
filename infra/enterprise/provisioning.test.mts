// Contract checks for the documents deployed by main.bicep. These do not execute APIM.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name:string) => readFileSync(new URL(name,import.meta.url),'utf8');
const bicep = read('main.bicep');
const common = read('policies/common.xml');
const workspace = read('policies/workspace.xml');
const operation = read('policies/sandbox.xml');
const sandbox = workspace + operation;

test('each fully assembled Consumption gateway policy fits the 16 KiB deployment limit', () => {
    const verify = read('policies/verify-git.xml');
    assert.ok(bicep.includes("replace(loadTextContent('policies/common.xml'), '__WORKSPACE__', loadTextContent('policies/workspace.xml'))"));
    const documents = {
        api: common.replace('__WORKSPACE__', workspace),
        operation,
        enrollment: read('policies/connection.xml').replace('__VERIFY_GIT__', verify),
        decision: read('policies/webhook.xml').replace('__VERIFY_GIT__', verify)
    };
    for (const [name, xml] of Object.entries(documents)) {
        assert.doesNotMatch(xml, /__(WORKSPACE|VERIFY_GIT)__/);
        assert.ok(Buffer.byteLength(xml.replaceAll('\n','\r\n')) <= 16 * 1024, name);
    }
    assert.ok(documents.api.indexOf('name="owner"') < documents.api.indexOf('name="owned"'));
    assert.ok(workspace.includes('name="verifiedWorkspace" value="@(true)"'));
    assert.ok(operation.includes('("verifiedWorkspace", false)'));
});

test('the gateway only exposes the supported provisioning routes and binds each named value', () => {
    const operations = [...bicep.matchAll(/\{ id: '([^']+)', method: '([^']+)', url: '([^']+)' \}/g)];
    const routes = Object.fromEntries(operations.map(([,id,method,path])=>[id,method+' '+path]));
    assert.equal(operations.length,14);
    assert.deepEqual(routes,{
        profile:'GET /profile',create:'POST /sandboxes',recover:'GET /requests/{requestId}',
        show:'GET /sandboxes/{id}',remove:'DELETE /sandboxes/{id}',checkout:'POST /sandboxes/{id}/checkout',
        start:'POST /sandboxes/{id}/start',activate:'POST /sandboxes/{id}/activate',
        read:'POST /sandboxes/{id}/git/read',write:'POST /sandboxes/{id}/git/write',close:'POST /sandboxes/{id}/git/close',
        'git-status':'GET /git','git-login':'POST /git/login','git-confirm':'POST /git/confirm'
    });
    const xml = [common,sandbox,read('policies/connection.xml'),read('policies/webhook.xml'),read('policies/verify-git.xml')].join('\n');
    for (const [,key] of xml.matchAll(/\{\{(ahp-[a-z-]+)\}\}/g)) {
        assert.ok(bicep.includes("'" + key + "':") && bicep.includes("'" + key + "'\n"),key);
    }
    assert.ok(!xml.includes('gitClientSecret'));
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
