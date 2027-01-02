import { strict as assert } from 'node:assert';
import { randomUUID as id } from 'node:crypto';
import { test } from 'node:test';
import { directPin, checkPlan } from './fleet-renewal.mts';
import { profilePolicy } from './native/renewal.mts';
import { template } from './first-use.mts';
import { runtimePath } from './identity.mts';
import { wire } from './native/wire.mts';
import { directPodFixture } from './fixtures/direct-pod.mts';

function fixture() {
    const unit = { key: 'a1b2c3d4', journalUid: id(), principal: id() };
    const fleet = {
        tenant: id(), apiId: id(), clientId: id(), host: 'example.eastus2.cloudapp.azure.com',
        capacity: [unit], claimsUid: id()
    };
    const c = { ...unit, tenant: fleet.tenant, owner: id(), intent: id() };
    const pin = { key: c.key, sandboxId: id(), providerId: id(), attachmentEpoch: id(), profileVersion: '1', policyHash: 'a'.repeat(64) };
    const workspace = 'ahp-' + unit.key;
    const data = {
        workspace, workspaceId: id(), name: 'personal', tenant: c.tenant, ownerId: c.owner, claim: c.intent,
        phase: 'bound', requestId: id(), sandboxId: pin.sandboxId, memberIntent: id()
    };
    const doc = { metadata: { uid: unit.journalUid }, immutable: true, data };
    const meta = { id: pin.sandboxId, workspace, name: data.name, labels: { 'ahp-intent': data.requestId } };
    const replies: Record<string, any> = {
        GetWorkspace: { workspace: { metadata: { id: data.workspaceId, name: workspace, labels: { 'ahp-claim': c.intent } } } },
        ListWorkspaceMembers: { members: [{ principalSubject: c.principal, role: 1 }] },
        ListSandboxes: { sandboxes: [{ metadata: meta }] },
        GetSandbox: { sandbox: { metadata: meta, status: { phase: 2 } } }
    };
    const client = {
        async unary(method: string, req: any) {
            assert.equal(method === 'GetWorkspace' ? req.name : req.workspaceScope.workspace, workspace);
            assert.ok(Object.hasOwn(replies, method));
            return replies[method];
        }
    };
    return { fleet, c, pin, doc, replies, client };
}

function freshBinding() {
    const { fleet, c, pin, doc, replies, client } = fixture();
    const image = 'test.azurecr.io/remote-ahp@sha256:' + 'a'.repeat(64);
    const binary = runtimePath;
    const account = 'example-account', fresh = { key: pin.key, image };
    const plan = { clientId: id(), account, binary, slots: [fresh] };
    const { workspace, workspaceId, name } = doc.data;
    const { providerId, profileVersion, attachmentEpoch, policyHash } = pin;
    Object.assign(doc.data, { providerId, profileVersion, attachmentEpoch, policyHash, image, foundry: account });
    const s = replies.GetSandbox.sandbox;
    s.metadata.labels['owner-id'] = c.owner;
    s.spec = template({
        ...fleet, workspace, workspaceId, name, ownerId: c.owner, journalUid: c.journalUid,
        image, binary, foundry: account
    });
    const { endpoints, binaries } = profilePolicy({ host: account + '.openai.azure.com', port: 443, binary });
    const rule = { name: '_provider_shared_foundry', endpoints: [{ ...endpoints[0], providerCredentialed: true }], binaries };
    const cfg: any = {
        workspace, providerAttachmentEpoch: attachmentEpoch, policyHash, configurationAdmitted: true, policySource: 1,
        policyValidationFailureMode: 'fail_closed', policy: { ...s.spec.policy, networkPolicies: { [rule.name]: rule } }
    };
    const peer: any = {
        async unary(method: string, req: any) {
            if (method !== 'GetSandboxConfig') return client.unary(method, req);
            assert.deepEqual(req, { workspaceScope: { workspace }, name });
            const config = wire('Config');
            return config.decode(config.encode(cfg));
        }
    };
    const pod = directPodFixture(workspace, name, pin.sandboxId, image);
    const read = () => directPin(c, fresh, plan, fleet, doc, peer, async path => {
        assert.equal(path, '/api/v1/namespaces/remote-ahp-workloads/pods/' + pod.metadata.name);
        return pod;
    });
    return { plan, fleet, doc, s, rule, read, cfg, pin: { sandboxId: pin.sandboxId, providerId, profileVersion, attachmentEpoch, policyHash }, pod, replies };
}

test('new slot verifies sealed owner, image, provider policy and attachment before renewal', async () => {
    const { read, pin, plan, fleet } = freshBinding();
    checkPlan(plan, fleet, []);
    assert.deepEqual(await read(), pin);
    assert.throws(() => checkPlan(plan, fleet, [plan.clientId]));
    for (const change of [{ clientId: fleet.apiId }, { clientId: fleet.capacity[0].principal }, { account: 'other.invalid' },
    { slots: [] }, { slots: [plan.slots[0], plan.slots[0]] }, { secret: 'forbidden' }, { binary: '/usr/bin/copilot' }, { binary: plan.binary.replace('linux-x64', 'linux-arm64') },
    { slots: [{ ...plan.slots[0], image: 'untrusted:latest' }] }, { slots: [{ ...plan.slots[0], ...pin }] }])
        assert.throws(() => checkPlan({ ...plan, ...change }, fleet, []));
    for (const alter of [
        (f: any) => f.doc.data.ownerId = id(), (f: any) => f.doc.data.claim = id(), (f: any) => f.doc.metadata.uid = id(),
        (f: any) => f.doc.immutable = false, (f: any) => f.doc.data.phase = 'intent', (f: any) => f.doc.data.requestId = id(),
        (f: any) => f.replies.GetWorkspace.workspace.metadata.labels['ahp-claim'] = id(),
        (f: any) => f.replies.ListWorkspaceMembers.members[0].role = 2,
        (f: any) => f.replies.ListWorkspaceMembers.members[0].principalSubject = id(),
        (f: any) => f.replies.ListSandboxes.nextPageToken = 'other',
        (f: any) => f.s.spec.providers = ['foreign'], (f: any) => f.s.status.phase = 1,
        (f: any) => f.cfg.settings = { proposal_approval_mode: { value: { stringValue: 'auto' } } },
        (f: any) => f.doc.data.attachmentEpoch = id(), (f: any) => f.doc.data.policyHash = 'e'.repeat(64),
        (f: any) => f.doc.data.foundry = 'different', (f: any) => f.doc.data.image = 'other',
        (f: any) => f.doc.data.profileVersion = '2', (f: any) => f.s.metadata.labels['owner-id'] = id(),
        (f: any) => f.s.spec.command = ['unapproved'], (f: any) => f.s.spec.template.image = 'other',
        (f: any) => f.cfg.configurationAdmitted = false, (f: any) => f.cfg.policyValidationFailureMode = 'open',
        (f: any) => f.cfg.policy.networkPolicies.extra = f.rule, (f: any) => f.rule.binaries[0].path = '/bin/curl',
        (f: any) => f.rule.endpoints[0].rules[0].allow.method = 'GET', (f: any) => f.rule.endpoints[0].providerCredentialed = false
    ]) {
        const copy = freshBinding();
        alter(copy);
        await assert.rejects(copy.read());
    }
});

test('stock gateway defaults and the optional OpenShell log level do not change renewal eligibility', async () => {
    const { read, pod, pin } = freshBinding();
    const env = pod.spec.containers[0].env;
    env.find((e: any) => e.name === 'OPENSHELL_TELEMETRY_ENABLED').value = 'false';
    env.find((e: any) => e.name === 'OPENSHELL_OCI_IMAGE_USER').value = '';
    env.push({ name: 'OPENSHELL_LOG_LEVEL', value: 'info' });
    env.reverse();
    delete pod.spec.securityContext.supplementalGroupsPolicy;
    pod.metadata.ownerReferences[0].apiVersion = 'agents.x-k8s.io/v1alpha1';
    assert.deepEqual(await read(), pin);
});

test('direct renewal checks the admitted Pod on every renewal, including after a successful one', async () => {
    for (const alter of [
        (p: any) => p.metadata.deletionTimestamp = 'now', (p: any) => p.status.phase = 'Failed',
        (p: any) => p.metadata.labels['openshell.ai/boundary-pair'] = id(),
        (p: any) => p.metadata.ownerReferences[0].name = 'foreign', (p: any) => p.spec.restartPolicy = 'Always',
        (p: any) => p.metadata.annotations['openshell.ai/sandbox-id'] = id(),
        (p: any) => p.metadata.labels['azure.workload.identity/use'] = 'true',
        (p: any) => p.spec.runtimeClassName = 'runc', (p: any) => p.spec.hostPID = true,
        (p: any) => p.spec.serviceAccountName = 'provisioner', (p: any) => p.spec.automountServiceAccountToken = true,
        (p: any) => p.spec.dnsConfig.nameservers.push('1.1.1.1'),
        (p: any) => p.spec.securityContext.seccompProfile.type = 'Unconfined',
        (p: any) => p.spec.containers[0].securityContext.capabilities.add = ['SYS_ADMIN'],
        (p: any) => p.spec.containers[0].securityContext.readOnlyRootFilesystem = false,
        (p: any) => p.spec.containers[0].image = 'other', (p: any) => p.spec.containers[0].command = ['bad'],
        (p: any) => p.spec.containers[0].env.push({ name: 'AZURE_CLIENT_ID', value: id() }),
        (p: any) => p.spec.containers[0].env.push({ name: 'NODE_OPTIONS', value: 'bad' }),
        (p: any) => p.spec.initContainers[0].env = [{ name: 'LD_PRELOAD', value: 'bad' }],
        (p: any) => p.spec.containers[0].volumeMounts[0].subPath = 'other',
        (p: any) => p.spec.containers[0].volumeMounts[2].readOnly = false,
        (p: any) => p.spec.containers[0].volumeMounts.push({ name: 'openshell-sandbox-bootstrap', mountPath: '/private' }),
        (p: any) => p.spec.volumes[0].persistentVolumeClaim.claimName = 'foreign',
        (p: any) => p.spec.volumes[1].emptyDir.sizeLimit = '1Gi',
        (p: any) => p.spec.volumes[4].secret.secretName = 'other',
        (p: any) => p.spec.volumes.push({ name: 'identity', projected: { sources: [] } }),
        (p: any) => p.spec.volumes.push({ name: 'host', hostPath: { path: '/' } }),
        (p: any) => p.spec.initContainers.push({ name: 'other' }),
        (p: any) => p.spec.initContainers[0].image = 'other',
        (p: any) => p.spec.initContainers[1].securityContext.allowPrivilegeEscalation = true
    ]) {
        const { read, pod, pin } = freshBinding();
        assert.deepEqual(await read(), pin);
        alter(pod);
        await assert.rejects(read(), String(alter));
    }
});
