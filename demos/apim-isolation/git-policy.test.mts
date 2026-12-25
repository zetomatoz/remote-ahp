import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { fixturePolicy, path, userSecret } from './git-policy.mts';

const id = randomUUID();
const tag = '123456789abc';
for (const write of [false, true]) {
    for (const delegated of [false, true]) {
        test('fixture egress ' + (write ? 'write' : 'read') + (delegated ? ' delegated' : ' synthetic'), () => {
            const p = fixturePolicy(id, tag, write, delegated);
            assert.equal(p.defaultAction, 'Deny');
            assert.equal(p.trafficInspection, 'Full');
            const routes = ['info/refs', 'git-upload-pack', ...(write ? ['git-receive-pack'] : [])];
            assert.equal(p.rules.length, routes.length);
            for (const [index, rule] of p.rules.entries()) {
                assert.deepEqual(rule.match, {
                    scheme: 'https',
                    host: delegated ? 'ahpgw' + tag + '.azure-api.net' : id + '--8080.eastus2.adcproxy.io',
                    path: (delegated ? '/fixture' : '') + path + '/' + routes[index],
                    methods: [index === 0 ? 'GET' : 'POST'],
                    normalizePath: true
                });
                assert.equal(rule.action.type, 'Transform');
                const [auth, cookie, proof] = rule.action.headers;
                assert.equal(auth.name, 'Authorization');
                if (delegated) {
                    assert.equal(auth.operation, 'Set');
                    assert.deepEqual(auth.valueRef?.secretRef, {
                        secretId: userSecret(tag, id),
                        secretKey: 'user',
                        format: 'Bearer {value}'
                    });
                } else assert.deepEqual(auth, { name: 'Authorization', operation: 'Remove' });
                assert.deepEqual(cookie, { operation: 'Remove', name: 'Cookie' });
                assert.equal(proof.name, 'x-pilot-git');
                assert.equal(proof.valueRef?.secretRef.secretKey, 'git');
                assert.notEqual(proof.valueRef?.secretRef.secretId, userSecret(tag, id));
                assert(!rule.action.headers.some((h) => 'value' in h));
            }
        });
    }
}
test('a caller cannot substitute a destination or secret name', () => {
    assert.throws(() => fixturePolicy('attacker.invalid', tag, true, true));
    assert.throws(() => fixturePolicy(id, 'bad.example', true, true));
    assert.throws(() => userSecret(tag, '../other'));
});
