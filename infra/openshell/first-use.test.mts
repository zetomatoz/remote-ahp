import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reconcile, template, sandboxLabels, runtime, type Slot, type Operations } from './first-use.mts';
import { wire } from './native/wire.mts';
import { runtimePath } from './identity.mts';

const slot: Slot = {
    tenant: randomUUID(), ownerId: randomUUID(), apiId: randomUUID(), clientId: randomUUID(),
    workspace: 'ahp-12345678', workspaceId: randomUUID(), host: 'example.eastus2.cloudapp.azure.com', name: 'personal', journalUid: randomUUID(),
    binary: runtimePath, foundry: 'example-account',
    image: 'test.azurecr.io/remote-ahp@sha256:' + 'a'.repeat(64)
};
function fixture() {
    const record: Awaited<ReturnType<Operations['read']>> = { version: '1' };
    const guests: Awaited<ReturnType<Operations['inventory']>> = [];
    const events: string[] = [];
    const ops: Operations = {
        read: async () => ({ ...record }), inventory: async () => guests.slice(),
        reserve: async (version, requestId) => {
            assert.equal(record.version, version);
            assert.equal(record.requestId, undefined);
            events.push('intent');
            Object.assign(record, { version: '2', requestId });
        },
        create: async (requestId) => {
            assert.equal(record.requestId, requestId);
            events.push('create');
            const result = { id: randomUUID(), workspace: slot.workspace, name: slot.name, image: slot.image, labels: sandboxLabels(slot, requestId) };
            guests.push(result);
            return result;
        },
        bind: async (requestId, sandboxId) => {
            assert.equal(record.requestId, requestId);
            assert.equal(record.sandboxId, undefined);
            events.push('bind');
            record.sandboxId = sandboxId;
        },
        activate: async a => {
            assert.equal(a, record.sandboxId);
            events.push('activate');
        }
    };
    return { ops, record, guests, events };
}
test('competing controllers can only issue a single create', async () => {
    const { ops, events } = fixture();
    const result = await Promise.allSettled([reconcile(slot, ops), reconcile(slot, ops)]);
    assert.equal(result.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(events.filter(x => x === 'create').length, 1);
});
test('lost response can only recover the matching recorded result and immutable ID', async () => {
    const { ops, record, events, guests } = fixture();
    const original = ops.create;
    ops.create = async id => { await original(id); throw Error(); };
    await assert.rejects(reconcile(slot, ops));
    const guest = guests.pop()!;
    await assert.rejects(reconcile(slot, ops));
    guests.push({ ...guest, labels: sandboxLabels(slot, randomUUID()) });
    await assert.rejects(reconcile(slot, ops));
    guests[0] = guest;
    await reconcile(slot, ops);
    assert.equal(record.sandboxId, guest.id);
    guests[0] = { ...guest, id: randomUUID() };
    await assert.rejects(reconcile(slot, ops));
    guests[0] = { ...guest, workspace: 'default' };
    await assert.rejects(reconcile(slot, ops));
    assert.deepEqual(events, ['intent', 'create', 'bind', 'activate']);
});
test('preexisting contents or a failed intent write stop before creation', async () => {
    const { ops, events, guests } = fixture();
    guests.push({ name: slot.name, workspace: slot.workspace, image: slot.image, id: randomUUID() });
    await assert.rejects(reconcile(slot, ops));
    guests.length = 0;
    ops.reserve = async () => { throw Error(); };
    await assert.rejects(reconcile(slot, ops));
    assert.deepEqual(events, []);
});
test('stock creation request pins the provider, image, runtime and owner', () => {
    const spec = template(slot), requestId = randomUUID();
    const create = wire('Create');
    const encoded = create.decode(create.encode({ spec, requestId, labels: sandboxLabels(slot, requestId) }));
    assert.equal(encoded.labels['owner-id'], slot.ownerId);
    assert.equal(encoded.labels['ahp-intent'], requestId);
    assert.deepEqual(encoded.spec.providers, ['shared-foundry']);
    assert.equal(encoded.spec.template.runtimeClassName, runtime);
    assert.equal(encoded.spec.policy.landlock.compatibility, 'hard_requirement');
    assert.deepEqual(encoded.spec.policy.filesystem.readWrite, ['/sandbox', '/tmp', '/dev/null']);
    assert.deepEqual(encoded.spec.policy.networkPolicies ?? {}, {});
    assert.throws(() => template({ ...slot, foundry: 'evil.example' }));
    assert.throws(() => template({ ...slot, image: 'test:latest' }));
    assert.throws(() => template({ ...slot, binary: '/other/path' }));
});
