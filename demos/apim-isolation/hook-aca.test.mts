import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
    gitCommand,
    hookPolicy,
    identitySettings,
    verifyHookPolicy,
    verifyIdentitySettings
} from './hook-aca.mts';

const fixture = randomUUID();
const tag = 'abcdef123456';
const miId =
    '/subscriptions/' +
    randomUUID() +
    '/resourceGroups/rg-ahp-pilot-' +
    tag +
    '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/hook';
const audience = 'api://' + randomUUID();
const endpoint = 'https://ahpgw' + tag + '.azure-api.net/pilot/git';
const host = fixture + '--8080.eastus2.adcproxy.io';
const path = '/synthetic/team/_git/pilot/';

test('only the egress proxy can use the single managed identity', () => {
    const vm = { identitySettings: identitySettings(miId) };
    verifyIdentitySettings(vm, miId.toLowerCase());
    assert.throws(() => verifyIdentitySettings({}, miId));
    assert.throws(() =>
        verifyIdentitySettings({ identitySettings: [...vm.identitySettings, ...vm.identitySettings] }, miId)
    );
    assert.throws(() => verifyIdentitySettings(vm, miId + 'other'));
    vm.identitySettings[0].lifecycle = 'Main';
    assert.throws(() => verifyIdentitySettings(vm, miId));
});

for (const mode of ['read', 'write'] as const) {
    test('direct Git ' + mode + ' with only authenticated decisions sent to APIM', () => {
        const policy = hookPolicy(fixture, tag, miId, audience, '/pilot/git', mode);
        const routes = ['info/refs', 'git-upload-pack', ...(mode === 'write' ? ['git-receive-pack'] : [])];
        assert.equal(policy.defaultAction, 'Deny');
        assert.equal(policy.trafficInspection, 'Full');
        assert.equal(policy.rules.length, routes.length);
        for (const [i, rule] of policy.rules.entries()) {
            assert.deepEqual(rule.match, {
                host,
                path: path + routes[i],
                scheme: 'https',
                methods: [i ? 'POST' : 'GET'],
                normalizePath: true
            });
            assert.deepEqual(rule.hookRef, {
                endpoint,
                timeoutMs: 5000,
                failBehavior: 'Deny',
                authHeaders: [
                    {
                        name: 'Authorization',
                        operation: 'Set',
                        valueRef: {
                            managedIdentityRef: {
                                resource: audience,
                                type: 'UserAssigned',
                                identityResourceId: miId,
                                format: 'Bearer {value}'
                            }
                        }
                    }
                ]
            });
        }
        verifyHookPolicy(policy, policy);
        verifyHookPolicy({ http: policy }, policy);
        verifyHookPolicy({ ...policy, http: policy }, policy);
        assert.throws(() => verifyHookPolicy(policy));
    });

    test('APIM proof is pinned to the hook and independent from Git ' + mode, () => {
        const policy = hookPolicy(fixture, tag, miId, 'subscription', '/pilot/git', mode);
        const managed = hookPolicy(fixture, tag, miId, audience, '/pilot/git', mode);
        const secretRef = { secretId: 'hook-' + tag, secretKey: 'proof', format: '{value}' };
        const auth = { name: 'Ocp-Apim-Subscription-Key', operation: 'Set', valueRef: { secretRef } };
        assert.deepEqual(
            policy.rules.map((r) => r.match),
            managed.rules.map((r) => r.match)
        );
        for (const rule of policy.rules) {
            assert.equal(rule.hookRef.endpoint, endpoint);
            assert.deepEqual(rule.hookRef.authHeaders, [auth]);
        }
        verifyHookPolicy({ ...policy, http: policy }, policy);
        assert.throws(() => verifyHookPolicy(policy, managed));
        assert.throws(() => verifyHookPolicy(managed, policy));
        assert.throws(() => verifyHookPolicy(policy));
        assert.throws(() => hookPolicy(fixture, tag, miId, 'subscription', '/other', mode));
        const bad = [
            { ...auth, name: 'Authorization' },
            { ...auth, value: 'literal' },
            { ...auth, valueRef: { secretRef, managedIdentityRef: {} } },
            ...[{ secretId: 'other' }, { secretKey: 'user' }, { format: 'Bearer {value}' }].map((change) => ({
                ...auth,
                valueRef: { secretRef: { ...secretRef, ...change } }
            }))
        ];
        for (const header of bad) {
            const rule = policy.rules[1];
            const altered = { ...rule, hookRef: { ...rule.hookRef, authHeaders: [header] } };
            const rules = policy.rules.map((current, i) => (i === 1 ? altered : current));
            assert.throws(() => verifyHookPolicy({ ...policy, rules }, policy));
        }
    });
}

test('policy readback rejects extra routes, credentials, forwarded guest headers and fail-open behavior', () => {
    const policy = hookPolicy(fixture, tag, miId, audience, '/pilot/git', 'read');
    const rule = policy.rules[0];
    const hook = rule.hookRef;
    const auth = hook.authHeaders[0];
    const invalid = [
        { action: { type: 'Allow' } },
        { match: { ...rule.match, path: '*' } },
        { match: { ...rule.match, host: 'other.invalid' } },
        { match: { ...rule.match, methods: ['GET', 'POST'] } },
        { hookRef: { ...hook, requestHeaders: ['Authorization'] } },
        { hookRef: { ...hook, failBehavior: 'Allow' } },
        { hookRef: { ...hook, endpoint: 'https://other.invalid' } },
        { hookRef: { ...hook, authHeaders: [{ ...auth, value: 'static' }] } },
        { hookRef: { ...hook, authHeaders: [{ ...auth, valueRef: { ...auth.valueRef, secretRef: {} } }] } }
    ];
    for (const changed of invalid) {
        const altered = { ...policy, rules: [{ ...rule, ...changed }, policy.rules[1]] };
        assert.throws(() => verifyHookPolicy({ ...policy, http: altered }, policy));
        assert.throws(() => verifyHookPolicy({ ...altered, http: policy }, policy));
    }
    assert.throws(() => verifyHookPolicy({ ...policy, enforcementMode: 'Audit' }, policy));
    assert.throws(() => verifyHookPolicy({ ...policy, hostRules: [{}] }, policy));
    assert.throws(() => verifyHookPolicy({ ...policy, transportRules: { defaultAction: 'Allow' } }, policy));
    verifyHookPolicy({ defaultAction: 'Deny' });
});

test('reject unrelated destinations and unrestricted commands', () => {
    assert.throws(() => hookPolicy('other.invalid', tag, miId, audience, '/pilot/git', 'read'));
    assert.throws(() => hookPolicy(fixture, tag, miId, audience, '//other.invalid', 'read'));
    assert.throws(() =>
        hookPolicy(fixture, tag, miId, 'https://management.azure.com/', '/pilot/git', 'read')
    );
    assert.throws(() => hookPolicy(fixture, tag, miId, audience, '/../git', 'read'));
    assert.throws(() => gitCommand(tag, fixture, 'clone; exit 0'));
    assert.throws(() => gitCommand(tag, 'other.invalid', 'clone'));
    for (const op of ['clone', 'pull', 'push', 'deny-read', 'deny-push']) {
        const script = gitCommand(tag, fixture, op);
        assert(script.includes('https://' + host + path.slice(0, -1)));
        assert(!script.includes('azure-api.net') && !script.includes('Authorization'));
        assert(script.includes('http.followRedirects=false') && script.includes('GIT_TERMINAL_PROMPT=0'));
    }
});
