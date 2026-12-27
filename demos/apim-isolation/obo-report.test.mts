import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { report, type Diagnostic } from './obo-report.mts';

const workspace = randomUUID();
const account = `/subscriptions/${randomUUID()}/resourceGroups/test/providers/Microsoft.CognitiveServices/accounts/testai`;
const at = new Date().toISOString();
const a = {label:'alpha' as const, owner:randomUUID(), at, input:11, output:3, requestId:randomUUID()};
const b = {label:'beta' as const, owner:randomUUID(), at, input:12, output:2, apimRequestId:randomUUID()};
const first = {At:Date.parse(at), Label:a.label, Input:11, Output:3, RequestId:a.requestId};
const second = {At:Date.parse(at), Label:b.label, Input:12, Output:2, RequestId:b.apimRequestId};
const compare = (rows: Diagnostic[]) => report(workspace, account, 'model', [a,b], () => rows);

test('limit the diagnostic query to the two owners and return only selected evidence', () => {
    const result = report(workspace, account, 'model', [a,b], (id, query) => {
        assert.equal(id, workspace);
        for (const value of [account, a.owner, b.owner, 'model', 'TimeGenerated between', 'RequestResponse',
            'modelDeploymentName', 'callerObjectId', 'promptTokens', 'completionTokens']) assert.ok(query.includes(value));
        assert.ok(query.endsWith('| project At, Label, RequestId, Input, Output'));
        return [{...first, Input:'11', Output:'3', extra:'sensitive'}, second];
    });
    assert.equal(result.verified, true);
    assert.deepEqual(result.totals, [
        {label:'alpha', requests:1, input:11, output:3, total:14},
        {label:'beta', requests:1, input:12, output:2, total:14}
    ]);
    for (const value of [a.owner, b.owner, 'sensitive']) assert.ok(!JSON.stringify(result).includes(value));
    assert.throws(() => report(workspace, account, "model'", [a,b], () => []));
    assert.throws(() => report(workspace, account, 'model', [a,{...b, owner:a.owner}], () => []));
});

test('reject swapped callers, conflicting IDs, incorrect counts and missing evidence', () => {
    assert.equal(compare([{...first, Label:b.label}, second]).matches[0].method, 'owner-mismatch');
    assert.equal(compare([first, {...first, Output:7}, second]).matches[0].method, 'ambiguous');
    assert.equal(compare([{...first, Input:1}, second]).matches[0].method, 'usage-mismatch');
    assert.equal(compare([{...first, Input:'None'}, second]).verified, false);
    assert.equal(compare([{...first, RequestId:randomUUID()}, second]).verified, false);
    assert.equal(compare([]).verified, false);
});

test('use time and usage only for a unique, uncorrelated, nearby observation in both directions', () => {
    const row = {...first, RequestId:'', At:String(first.At)};
    assert.equal(compare([row, second]).matches[0].method, 'time-and-usage');
    assert.equal(compare([row, row, second]).verified, false);
    assert.equal(compare([{...row, At:first.At + 60_001}, second]).verified, false);
    assert.equal(report(workspace, account, 'model', [a,b,a], () => [row, second]).verified, false);
    assert.equal(report(workspace, account, 'model', [{...a, requestId:undefined},b], () => [first, second]).verified, false);
    assert.equal(compare([row,second]).totals[0].requests,0);
});
