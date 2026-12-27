import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { verifyHookPolicy } from './hook-aca.mts';
import { probeCommand, responsePolicy, sandboxRequest, summarize, type Pilot } from './obo-aca.mts';

const run = 'aabbcc123456';
const sub = randomUUID();
const rg = 'rg-ahp-pilot-' + run;
const pilot: Pilot = {
    sub, rg, run, tenant: randomUUID(), owner: randomUUID(), group: 'ahpsg' + run,
    miId: '/subscriptions/' + sub + '/resourceGroups/' + rg + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/proxy',
    account: 'modelaccount', deployment: 'approved-model'
};
const hook = { endpoint: 'https://ahpgw' + run + '.azure-api.net/obo/alpha', resource: 'api://' + randomUUID() };
const requestId = randomUUID();
const correlationId = randomUUID();
const response = 'HTTP/2 200\r\nx-request-id: ' + requestId +
    '\r\nx-ms-correlation-request-id: ' + correlationId +
    '\r\nAuthorization: Bearer synthetic-secret\r\n\r\n' + JSON.stringify({
        status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'PONG' }] }],
        usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10, prompt: 'untrusted' }
    }) + '\n200';

test('a new pilot is disposable, isolated and cannot acquire the proxy identity', () => {
    const nonce = randomUUID();
    const request = sandboxRequest(pilot, nonce);
    assert.deepEqual(request.labels, { 'remote-ahp': run, tenant: pilot.tenant, role: 'obo-aca', owner: pilot.owner, nonce });
    assert.deepEqual(request.lifecycle, {
        autoDelete: { enabled: true, trigger: 'AfterCreation', deleteIntervalSeconds: 10800 },
        autoSuspend: { enabled: false }
    });
    assert.deepEqual(request.sourcesRef, { diskImage: { name: 'azure-dev', isPublic: true } });
    assert.deepEqual(request.identitySettings, [{ identity: pilot.miId, lifecycle: 'None' }]);
    assert.deepEqual(request.ports, []);
    verifyHookPolicy(request.egressPolicy);
    assert.throws(() => sandboxRequest({ ...pilot, owner: 'wrong' }, nonce));
    assert.throws(() => sandboxRequest({ ...pilot, rg: 'unrelated' }, nonce));
});

test('only the approved Responses POST reaches the pinned, identity-authenticated webhook', () => {
    const policy = responsePolicy(pilot, hook);
    verifyHookPolicy({ ...policy, http: policy }, policy);
    assert.equal(policy.defaultAction, 'Deny');
    assert.equal(policy.rules.length, 1);
    const rule = policy.rules[0];
    assert.equal(rule.hookRef.timeoutMs, 10000);
    assert.deepEqual(rule.match, {
        scheme: 'https', host: 'modelaccount.services.ai.azure.com', path: '/openai/v1/responses',
        methods: ['POST'], normalizePath: true
    });
    assert.deepEqual(rule.hookRef.authHeaders[0].valueRef.managedIdentityRef, {
        resource: hook.resource, identityResourceId: pilot.miId, type: 'UserAssigned', format: 'Bearer {value}'
    });
    const expanded = structuredClone(policy);
    expanded.rules[0].match.methods.push('HEAD');
    assert.throws(() => verifyHookPolicy(expanded, policy));
    const crossed = responsePolicy(pilot, { ...hook, endpoint: hook.endpoint.replace('alpha', 'beta') });
    assert.throws(() => verifyHookPolicy(crossed, policy));
    assert.throws(() => verifyHookPolicy(policy));
    for (const endpoint of [hook.endpoint + '?token=abc', hook.endpoint + '/../other',
        hook.endpoint.replace('.net/', '.net.evil/'), hook.endpoint.replace(run, 'other')]) {
        assert.throws(() => responsePolicy(pilot, { ...hook, endpoint }));
    }
    assert.throws(() => responsePolicy({ ...pilot, sub: randomUUID() }, hook));
    assert.throws(() => responsePolicy(pilot, { ...hook, resource: 'https://management.azure.com' }));
    assert.throws(() => probeCommand({ ...pilot, deployment: 'model\nPROBE\n' }));
});

test('guest sends one fixed tool-free request with CA validation and returns only safe evidence', () => {
    const command = probeCommand(pilot);
    const js = command.split("<<'PROBE'\n")[1].split('\nPROBE')[0];
    let calls = 0;
    const output: string[] = [];
    runInNewContext(js, {
        require(name: string) {
            assert.equal(name, 'node:child_process');
            return {
                spawnSync(binary: string, args: string[], input: { input: string }) {
                    calls++;
                    assert.equal(binary, 'curl');
                    assert.equal(args.at(-1), 'https://modelaccount.services.ai.azure.com/openai/v1/responses');
                    assert.equal(args[args.indexOf('--cacert') + 1], '/usr/local/share/ca-certificates/adc-proxy-ca.crt');
                    assert(!args.some(s => /authorization|api-key|--insecure|--location/i.test(s)));
                    assert.deepEqual(JSON.parse(input.input), {
                        model: pilot.deployment, input: 'Output exactly PONG with no punctuation.',
                        max_output_tokens: 256, reasoning: { effort: 'minimal' }, stream: false, store: false, tools: [], tool_choice: 'none'
                    });
                    return { status: 0, stdout: response };
                }
            };
        },
        console: { log(line: string) { output.push(line); } }
    });
    assert.equal(calls, 1);
    assert.equal(output.length, 1);
    assert.deepEqual(JSON.parse(output[0]), {
        status: 200, matched: true, requestId, correlationId,
        usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 }
    });
});

test('denials, partial outputs and transport failures cannot look like successful inference', () => {
    const rejected = 'HTTP/2 403\r\nAPIM-Request-ID: id-42\r\nX-Request-ID: Bearer secret\r\n\r\nprivate details\n403';
    assert.deepEqual(JSON.parse(JSON.stringify(summarize(rejected))), { status: 403, matched: false, apimRequestId: 'id-42' });
    assert(!summarize(response.replace('PONG', 'anything else')).matched);
    assert(!summarize(response.replace('completed', 'incomplete')).matched);
    assert.throws(() => summarize('\n000'));
});
