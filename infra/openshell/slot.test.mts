import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import * as first from './first-use.mts';
import { runtimePath } from './identity.mts';
import { add, test as compare, bindingPath } from './fleet-store.mts';
import { directPod } from './slot-access.mts';
import { pinFrom } from './native/binding.mts';
import { verifyDirectPod } from './native/pod.mts';
import { directPodFixture } from './fixtures/direct-pod.mts';

test('exact pod names match the stock OpenShell 0.1.15 shared workspace format', () => {
    assert.equal(directPod('otel-6bcf673c', 'otel-a'), 'os-sbx-v1-mivguxfnt7coh4wy');
    assert.equal(directPod('otel-dd86fde1', 'otel-b'), 'os-sbx-v1-ejvst6omgi57ktxt');
});

// Execute the actual worker entry point with in-memory Kubernetes, OpenShell and AHP peers.
const program = transformSync(readFileSync(new URL('slot.mts', import.meta.url)), { loader: 'ts', format: 'cjs', target: 'node24' }).code;
function fixture() {
    const key = 'abcd1234';
    const slot = {
        tenant: id(), apiId: id(), clientId: id(), host: 'test.eastus2.cloudapp.azure.com', workspace: 'ahp-' + key,
        name: 'personal', journalUid: id(), workspaceId: '', ownerId: '', foundry: 'test-account',
        image: 'test.azurecr.io/remote-ahp@sha256:' + '4'.repeat(64),
        binary: runtimePath
    };
    const data: Record<string, string> = {
        phase: 'empty', tenant: slot.tenant, workspace: slot.workspace, name: slot.name,
        workspaceId: id(), ownerId: id(), claim: id(), foundry: slot.foundry, image: slot.image, providerId: id(), profileVersion: '1'
    };
    const doc = { metadata: { uid: slot.journalUid, resourceVersion: '1' }, data, immutable: false };
    const sandboxId = id(), attachmentEpoch = id(), policyHash = 'e'.repeat(64);
    const pod = directPodFixture(slot.workspace, slot.name, sandboxId, slot.image);
    let sandbox: any, now = 0;
    const calls = { creates: 0, writes: 0, launches: 0, checks: 0, attempts: 0, ready: true };
    async function kube(path: string, patch?: any[]) {
        if (path === '/api/v1/namespaces/remote-ahp-workloads/pods/os-sbx-v1-v3vgquqx3isi2zcq') {
            assert.equal(patch, undefined);
            return structuredClone(pod);
        }
        assert.equal(path, '/api/v1/namespaces/ahp-access-' + key + '/configmaps/binding');
        if (patch) {
            assert.ok(!doc.immutable);
            for (const p of patch) {
                const parts = p.path.split('/').slice(1);
                const field = parts.pop();
                const o = parts.reduce((obj: any, k: string) => obj[k], doc);
                if (p.op === 'test') assert.equal(o[field], p.value);
                else { assert.equal(p.op, 'add'); o[field] = p.value; }
            }
            doc.metadata.resourceVersion = String(++calls.writes + 1);
            if (doc.immutable) assert.ok(data.phase === 'bound' && data.policyHash === policyHash &&
                data.attachmentEpoch === attachmentEpoch && data.sandboxId === sandboxId);
        }
        return structuredClone(doc);
    }
    const platform = {
        async identity() { }, async unary(method: string, request: any) {
            if (method === 'GetWorkspace') return { workspace: { metadata: { id: data.workspaceId, name: data.workspace, labels: { 'ahp-claim': data.claim } } } };
            if (method === 'ListSandboxes') return { sandboxes: sandbox ? [sandbox] : [] };
            if (method === 'CreateSandbox') {
                calls.creates++;
                assert.deepEqual(request.spec.providers, ['shared-foundry']);
                assert.deepEqual(request.spec.policy.networkPolicies, {});
                assert.equal(request.labels['owner-id'], data.ownerId);
                sandbox = {
                    metadata: { id: sandboxId, labels: request.labels, name: slot.name, workspace: slot.workspace },
                    status: { phase: 2 }, spec: request.spec
                };
            } else assert.equal(method, 'GetSandbox');
            return { sandbox };
        }
    };
    async function run() {
        const result = Promise.withResolvers<number>();
        const modules: Record<string, unknown> = {
            'node:https': { createServer: () => ({ listen() { } }) }, 'node:timers/promises': { setTimeout: async () => { now += 150000; } },
            './first-use.mts': first, './fleet-store.mts': {
                kube, add, test: compare, bindingPath,
                read: (path: string) => path.endsWith('slot.json') ? JSON.stringify(slot) : 'fixture'
            },
            './gateway.mts': { developer: () => { } }, './cluster-rpc.mts': { platformClient: () => platform },
            './native/pod.mts': { verifyDirectPod }, './native/binding.mts': {
                pinFrom,
                async captureBinding() { if (++calls.attempts === 1) throw Error(); return { attachmentEpoch, policyHash }; },
                async checkActive(_p: any, _s: any, box: string, record: any) {
                    assert.equal(box, sandboxId);
                    assert.deepEqual(record, data);
                    if (!calls.ready || ++calls.checks === 1) throw Error();
                }
            },
            './cluster.mts': {
                async serve(_server: any, _slot: any, _client: any, verify: () => Promise<void>) {
                    await verify();
                    calls.launches++;
                }
            }
        };
        runInNewContext(program, {
            require: (name: string) => modules[name], Date: { now: () => now },
            console: {
                log: (name: string) => { if (name === 'Sandbox ready.') result.resolve(204); },
                error: () => result.resolve(503)
            }
        });
        return result.promise;
    }
    return { run, doc, calls, pod };
}

test('a direct slot seals the provider binding once before starting AHP, then resumes without new writes', async () => {
    const { run, doc, calls } = fixture();
    assert.equal(await run(), 204);
    assert.equal(doc.immutable, true);
    assert.equal(await run(), 204);
    calls.ready = false;
    assert.equal(await run(), 503);
    assert.deepEqual([calls.creates, calls.writes, calls.launches, calls.attempts], [1, 2, 2, 2]);
});

test('a changed direct provider journal stops before sandbox creation', async () => {
    for (const change of [{ foundry: 'another' }, { image: 'wrong' }, { providerId: 'bad' }, { profileVersion: '2' }, { claim: 'wrong' }]) {
        const { run, doc, calls } = fixture();
        Object.assign(doc.data, change);
        assert.equal(await run(), 503);
        assert.deepEqual([calls.creates, calls.writes, calls.launches], [0, 0, 0]);
    }
});

test('a failed Pod check leaves the intent recoverable and blocks later reconnects on drift', async () => {
    const { run, doc, calls, pod } = fixture();
    pod.spec.automountServiceAccountToken = true;
    assert.equal(await run(), 503);
    assert.equal(doc.data.phase, 'intent');
    assert.equal(doc.immutable, false);
    assert.deepEqual([calls.creates, calls.writes, calls.launches], [1, 1, 0]);
    pod.spec.automountServiceAccountToken = false;
    assert.equal(await run(), 204);
    assert.equal(doc.immutable, true);
    pod.spec.containers[0].securityContext.readOnlyRootFilesystem = false;
    assert.equal(await run(), 503);
    assert.deepEqual([calls.creates, calls.writes, calls.launches], [1, 2, 1]);
});
