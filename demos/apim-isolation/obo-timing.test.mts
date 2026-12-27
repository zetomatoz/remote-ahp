import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { verifyTiming } from './obo-timing.mts';

const alpha = {label:'alpha', serverTime:100, assertionIat:50, assertionExp:180, expiresIn:120, extExpiresIn:600, after:220};
const beta = {...alpha, label:'beta', assertionExp:260, after:260};
const next = (label: string, serverTime: number) => ({
    label, serverTime, assertionIat:160, assertionExp:360, expiresIn:120, extExpiresIn:0,
    after:Math.max(360, serverTime + 120)
});

test('verify both lifetimes independently across unordered hooks and repeated calls', () => {
    const result = verifyTiming([
        next('beta', 300), next('alpha', 190), beta, {...next('alpha', 221), extra:'sensitive'},
        next('beta', 261), alpha, next('beta', 201), next('alpha', 290)
    ]);
    assert.equal(result.evidence, 'hook-token-timing-only');
    assert.equal(result.verified, true);
    assert.deepEqual(result.owners.map(o => [o.after, o.postExpiryCalls, o.firstPostExpiry?.serverTime]),
        [[220,2,221], [260,2,261]]);
    assert.ok(!JSON.stringify(result).includes('sensitive'));
});

test('reject exact boundaries, unchanged issue time, missing owners and a shorter simultaneous original', () => {
    const late = next('beta', 261);
    assert.equal(verifyTiming([alpha, beta, next('alpha', 220), late]).verified, false);
    assert.equal(verifyTiming([alpha, beta, next('alpha', 221), next('beta', 260)]).verified, false);
    assert.equal(verifyTiming([alpha, beta, next('alpha', 221), {...late, assertionIat:50}]).verified, false);
    assert.equal(verifyTiming([beta, late]).verified, false);
    assert.equal(verifyTiming([alpha, {...alpha, expiresIn:200, after:300}, beta, next('alpha', 221), late]).verified, false);
});

test('reject malformed timestamps, fabricated cutoffs and nonpositive renewed lifetimes', () => {
    for (const change of [{label:'unknown'}, {assertionIat:270}, {assertionExp:261}, {expiresIn:0},
        {extExpiresIn:-1}, {serverTime:261.5}, {assertionIat:'160'}, {after:200}, {expiresIn:Number.MAX_SAFE_INTEGER}]) {
        assert.throws(() => verifyTiming([alpha, beta, next('alpha', 221), {...next('beta',261), ...change}]), /Invalid timing/);
    }
});
