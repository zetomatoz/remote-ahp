import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checks, modules } from '../scripts/coverage-report.mts';

const example = 'SF:app/dist/a.js\nLH:95\nLF:100\nBRH:90\nBRF:100\nDA:3,0\nend_of_record\n';
const paths = ['app/dist/a.js'];

test('coverage rejects missing, duplicate or corrupt modules', () => {
    assert.deepEqual(modules(example, paths)[0].missed, [3]);
    assert.throws(() => modules('', paths));
    assert.throws(() => modules(example + example, [...paths, 'other.js']));
    assert.throws(() => modules(example.replace('BRF:', 'BR:'), paths));
    assert.throws(() => modules(example.replace('LH:95', 'LH:110'), paths));
});

test('coverage scopes fail independently, count branches and weight lines by size', () => {
    const client = modules(example, paths);
    const demo = modules(example.replace('LH:95', 'LH:85'), paths);
    assert.deepEqual(checks(client, demo).map(r => r.ok), [true, true, true, true]);
    client[0].bh--;
    assert.deepEqual(checks(client, demo, 'production').map(r => r.ok), [true, false]);
    demo[0].lh--;
    assert.equal(checks(client, demo, 'demo')[0].ok, false);
    assert.equal(checks(client, demo, 'overall')[0].ok, false);
    client[0].lh *= 2;
    client[0].lf *= 2;
    assert.equal(checks(client, demo, 'overall')[0].ok, true);
});
