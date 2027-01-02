// One connector can access exactly one workspace. The private provisioner
// grants membership after an authorized capacity claim, then this process
// creates the sandbox once and seals its observed provider attachment.
import { createServer } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { add, bindingPath, kube, read, test } from './fleet-store.mts';
import { reconcile, template, uuid, sandboxLabels, type Slot, type Operations } from './first-use.mts';
import { platformClient } from './cluster-rpc.mts';
import { developer } from './gateway.mts';
import { serve } from './cluster.mts';
import { captureBinding, checkActive, pinFrom } from './native/binding.mts';
import { verifyDirectPod } from './native/pod.mts';

const slot: Slot = JSON.parse(read('/etc/ahp/slot.json'));
const spec = template(slot);
if (slot.workspaceId || slot.ownerId) throw Error('Owner must come from the binding');
const journal = bindingPath(slot.workspace.slice(4));
const platform = platformClient(slot.tenant);
const workspaceScope = { workspace: slot.workspace };
const checkUid = test('/metadata/uid', slot.journalUid);
let claim: string;
let providerId: string | undefined;

async function readBinding() {
    const doc = await kube(journal);
    const { metadata, data, immutable } = doc;
    if (data.workspaceId !== slot.workspaceId || data.claim !== claim ||
        metadata.uid !== slot.journalUid || data.tenant !== slot.tenant || data.ownerId !== slot.ownerId ||
        data.workspace !== slot.workspace || data.name !== slot.name || data.foundry !== slot.foundry ||
        data.image !== slot.image || data.profileVersion !== '1' || !uuid.test(data.providerId) ||
        (providerId && providerId !== data.providerId)) throw Error();
    if (data.phase === 'bound') {
        if (!immutable || !uuid.test(data.requestId)) throw Error();
        pinFrom(data);
    } else if (immutable || data.attachmentEpoch !== undefined || data.policyHash !== undefined || data.sandboxId ||
        !(data.phase === 'empty' && !data.requestId || data.phase === 'intent' && uuid.test(data.requestId))) throw Error();
    providerId = data.providerId;
    return doc;
}

// Poll read-only checks only. An ambiguous creation or journal patch is never retried.
async function waitForBinding<T>(check: () => Promise<T>) {
    const until = Date.now() + 300000;
    for (; ;) {
        try { return await check(); }
        catch {
            if (Date.now() >= until) throw Error('Provider not ready');
            await delay(2500);
        }
    }
}
const operations: Operations = {
    async read() {
        const { metadata, data } = await readBinding();
        return { version: metadata.resourceVersion, requestId: data.requestId, sandboxId: data.sandboxId };
    },
    async inventory() {
        await platform.identity();
        const { workspace } = await platform.unary('GetWorkspace', { name: slot.workspace });
        if (workspace?.metadata?.id !== slot.workspaceId || workspace.metadata.name !== slot.workspace ||
            workspace.metadata.labels?.['ahp-claim'] !== claim) throw Error();
        const result = await platform.unary('ListSandboxes', { workspaceScope, pageSize: 2 });
        if (result.nextPageToken) throw Error();
        return (result.sandboxes ?? []).map((s: any) => ({ ...s.metadata, image: s.spec?.template?.image }));
    },
    async reserve(version, requestId) {
        await kube(journal, [checkUid, test('/metadata/resourceVersion', version), test('/data/phase', 'empty'),
            add('/data/phase', 'intent'), add('/data/requestId', requestId)]);
        console.log('First-use intent recorded.');
    },
    async create(requestId) {
        const { sandbox } = await platform.unary('CreateSandbox', {
            workspaceScope, name: slot.name, requestId, spec, labels: sandboxLabels(slot, requestId)
        });
        return { ...sandbox.metadata, image: sandbox.spec?.template?.image };
    },
    async bind(requestId, id) {
        const doc = await readBinding();
        if (doc.data.phase !== 'intent' || doc.data.requestId !== requestId) throw Error();
        const { policyHash, attachmentEpoch } = await waitForBinding(async () => {
            const active = await captureBinding(platform, slot, id);
            await verifyDirectPod(kube, slot.workspace, slot.name, id, slot.image);
            return active;
        });
        pinFrom({ ...doc.data, sandboxId: id, policyHash, attachmentEpoch });
        await kube(journal, [checkUid, test('/data/phase', 'intent'), test('/data/requestId', requestId),
            test('/metadata/resourceVersion', doc.metadata.resourceVersion),
            add('/data/policyHash', policyHash), add('/data/attachmentEpoch', attachmentEpoch),
            add('/data/phase', 'bound'), add('/data/sandboxId', id), add('/immutable', true)]);
        console.log('Immutable sandbox binding saved.');
    },
    async activate(id) {
        const doc = await readBinding();
        if (doc.data.phase !== 'bound' || doc.data.sandboxId !== id) throw Error();
        const verify = async () => {
            await platform.identity();
            await verifyDirectPod(kube, slot.workspace, slot.name, id, slot.image);
            await checkActive(platform, slot, id, doc.data);
        };
        await waitForBinding(verify);
        await serve(server, slot, platform, verify, identify);
    }
};

const identify = developer(slot);
let status = 202;
const server = createServer({
    cert: read('/tls/tls.crt'), key: read('/tls/tls.key'), minVersion: 'TLSv1.2',
    headersTimeout: 10000, requestTimeout: 15000
}, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        if (req.url !== '/v1/me/sandbox' || !['GET', 'POST'].includes(req.method!) ||
            req.headers.host !== slot.host || req.headers.origin !== undefined ||
            req.headersDistinct.authorization?.length !== 1 || req.headers['transfer-encoding'] ||
            Number(req.headers['content-length'] ?? 0) !== 0) throw Error();
        const { ownerId } = await identify(req.headers.authorization!);
        if (slot.ownerId && ownerId !== slot.ownerId) throw Error();
        res.writeHead(status).end();
    } catch { res.writeHead(403).end(); }
});
server.listen(8443, '0.0.0.0');

async function start() {
    for (; ;) {
        const { metadata, data } = await kube(journal);
        if (metadata.uid !== slot.journalUid || data.tenant !== slot.tenant || data.workspace !== slot.workspace ||
            data.name !== slot.name) throw Error();
        if (['free', 'workspace-intent', 'member-intent'].includes(data.phase)) {
            await delay(4000);
            continue;
        }
        if (!['empty', 'intent', 'bound'].includes(data.phase) ||
            ![data.ownerId, data.workspaceId, data.claim].every(x => uuid.test(x))) throw Error();
        slot.ownerId = data.ownerId;
        slot.workspaceId = data.workspaceId;
        claim = data.claim;
        await reconcile(slot, operations);
        status = 204;
        console.log('Sandbox ready.');
        return;
    }
}
start().catch(() => { status = 503; console.error('Binding unavailable. Inspect retained intent.'); });
