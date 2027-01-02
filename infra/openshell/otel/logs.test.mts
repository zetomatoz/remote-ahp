import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Writer } from 'protobufjs';
import { decodeLogs } from './logs.mts';

const time = 1798840761872;
const nanos = String(time) + '000000';
const metadata = { uid: '00000000-1111-2222-3333-444444444444', product: { name: 'OpenShell Gateway' } };
const sandbox = { type: 'sandbox', uid: '55555555-6666-7777-8888-999999999999', name: 'personal' };
const label = { name: 'owner-id', value: '00000000-1111-2222-3333-666666666666' };
const created = {
    time, metadata, class_uid: 6003, activity_id: 1, status_id: 1, api: { operation: 'CreateSandbox' },
    resources: [{ ...sandbox, tags: [label] }]
};

// Encode OTLP without relying on the decoder schema.
function batch(events: object[], scope = 'openshell.ocsf') {
    const w = Writer.create().uint32(10).fork().uint32(18).fork();
    w.uint32(10).fork().uint32(10).string(scope).ldelim();
    for (const event of events) {
        w.uint32(18).fork().uint32(9).fixed64(nanos);
        w.uint32(42).fork().uint32(10).string(JSON.stringify(event)).ldelim().ldelim();
    }
    return w.ldelim().ldelim().finish();
}

test('only the stored sandbox tag contributes ownership, with the original OCSF event ID and timestamp', () => {
    const [event] = decodeLogs(batch([{
        ...created, actor: { user: { uid: 'Alice' } }, message: 'private', resources: [
            { type: 'workspace', name: 'private', tags: [{ ...label, value: 'Alice' }] },
            { ...sandbox, data: 'private', tags: [label, { name: 'other', value: 'private' }] }
        ]
    }]));
    assert.deepEqual(event, { scope: { name: 'openshell.ocsf' }, timeUnixNano: nanos, body: created });
});

test('other scopes, products, failures, replays and unrelated operations are not assignments', () => {
    assert.deepEqual(decodeLogs(batch([created], 'other')), []);
    const result = decodeLogs(batch([
        { ...created, metadata: { ...metadata, product: { name: 'OpenShell Sandbox Supervisor' } } },
        { ...created, status_id: 2 }, { ...created, status_detail: 'no_op:unchanged' },
        { ...created, api: { operation: 'ExecSandbox' } }, { ...created, activity_id: 4 },
        { ...created, class_uid: 6002 }, created
    ]));
    assert.deepEqual(result.map(r => r.body), [created]);
});

test('an unrecognized or missing owner label stays unattributed even with a matching actor', () => {
    for (const tags of [undefined, [{ ...label, value: 'private' }], [{ name: 'owner', value: 'Alice' }]]) {
        const event = { ...created, actor: { user: { uid: 'Alice' } }, resources: [{ ...sandbox, tags }] };
        assert.deepEqual(decodeLogs(batch([event]))[0].body.resources, [{ ...sandbox, tags: [] }]);
    }
});

test('personal workspaces use the lowercase Entra object ID on the stored sandbox only', () => {
    const oid = 'a44c4fb2-9999-4000-abcd-23456789abcd';
    const personal = { ...sandbox, name: 'personal' };
    const capture = (value: unknown) => decodeLogs(batch([{
        ...created, actor: { user: { uid: oid } }, resources: [
            { type: 'workspace', tags: [{ ...label, value: oid }] },
            { ...personal, tags: [{ ...label, value }, { name: 'email', value: 'private' }] }
        ]
    }]))[0].body.resources[0];
    assert.deepEqual(capture(oid), { ...personal, tags: [{ ...label, value: oid }] });
    for (const bad of [oid.toUpperCase(), [oid], undefined, 'Alice', 'Bob', 'private', oid + ' '])
        assert.deepEqual(capture(bad), { ...personal, tags: [] });
});

test('ambiguous and malformed creations fail without exposing arbitrary log content', () => {
    for (const bytes of [
        batch([{ ...created, resources: [sandbox, sandbox] }]),
        batch([{ ...created, resources: [{ ...sandbox, tags: [label, { ...label, value: 'Alice' }] }] }]),
        batch([{ ...created, resources: [{ ...sandbox, uid: 'private' }] }]),
        batch([{ ...created, resources: [{ ...sandbox, name: 'personal-other' }] }]),
        batch([{ ...created, metadata: { ...metadata, uid: 'private' } }]),
        batch([{ ...created, time: time + 1 }]), batch([created]).slice(0, -1)
    ]) assert.throws(() => decodeLogs(bytes), { message: 'Invalid OTLP log payload' });
});
