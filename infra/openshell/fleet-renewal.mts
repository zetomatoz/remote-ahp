// Renew a workspace provider only while its original assignment, sandbox,
// admitted Pod, effective policy and credential attachment still match.
import { readFile } from 'node:fs/promises';
import { accountName, directImage, runtimePath, uuid } from './identity.mts';
import { intentLabel } from './first-use.mts';
import { claims, type Claim, type Fleet, type Store } from './fleet.mts';
import { bindingPath, kube } from './fleet-store.mts';
import type { platformClient } from './cluster-rpc.mts';
import { exchangeFoundry } from './native/entra.mts';
import { captureBinding, pinFrom } from './native/binding.mts';
import { verifyDirectPod, type ReadPod } from './native/pod.mts';
import { renewal, watchRenewals } from './native/renewal.mts';

type Client = ReturnType<typeof platformClient>;
type SlotPlan = { key: string; image: string };
export type RenewalPlan = { clientId: string; account: string; binary: string; slots: SlotPlan[] };
const projected = '/var/run/secrets/azure/tokens/azure-identity-token';

export function checkPlan(plan: RenewalPlan, fleet: Fleet, reserved: string[]) {
    const blocked = [fleet.tenant, fleet.clientId, fleet.apiId, fleet.claimsUid,
    ...fleet.capacity.flatMap(u => [u.principal, u.journalUid]), ...reserved];
    if (Object.keys(plan).length !== 4 || !uuid.test(plan.clientId) || blocked.includes(plan.clientId) ||
        typeof plan.account !== 'string' || !accountName.test(plan.account) || plan.binary !== runtimePath ||
        !Array.isArray(plan.slots) || plan.slots.length !== fleet.capacity.length ||
        new Set(plan.slots.map(s => s.key)).size !== plan.slots.length ||
        !plan.slots.every(slot => Object.keys(slot).length === 2 && fleet.capacity.some(c => c.key === slot.key) &&
            typeof slot.image === 'string' && directImage.test(slot.image))) throw Error('Invalid renewal plan');
}

export async function directPin(c: Claim, slot: SlotPlan, plan: RenewalPlan, fleet: Fleet, doc: any, client: Client,
    readPod: ReadPod) {
    const workspace = 'ahp-' + c.key, workspaceScope = { workspace }, d = doc.data;
    if (slot.key !== c.key || d.image !== slot.image || d.foundry !== plan.account || doc.metadata.uid !== c.journalUid ||
        doc.immutable !== true || d.phase !== 'bound' || d.ownerId !== c.owner || d.tenant !== c.tenant || d.claim !== c.intent ||
        d.workspace !== workspace || !uuid.test(d.workspaceId) || d.name !== 'personal' ||
        !uuid.test(d.requestId) || !uuid.test(d.memberIntent)) throw Error('Changed assignment');
    const pin = pinFrom(d);
    const w = (await client.unary('GetWorkspace', { name: workspace })).workspace?.metadata;
    if (w?.id !== d.workspaceId || w.name !== workspace || w.labels?.['ahp-claim'] !== c.intent) throw Error();
    const members = await client.unary('ListWorkspaceMembers', { workspaceScope, pageSize: 2 });
    if (members.nextPageToken || members.members?.length !== 1 ||
        members.members[0].principalSubject !== c.principal || members.members[0].role !== 1) throw Error();
    const list = await client.unary('ListSandboxes', { workspaceScope, pageSize: 2 });
    if (list.nextPageToken || list.sandboxes?.length !== 1 || list.sandboxes[0].metadata?.id !== pin.sandboxId ||
        list.sandboxes[0].metadata.labels?.[intentLabel] !== d.requestId) throw Error();
    const active = await captureBinding(client, {
        tenant: fleet.tenant, apiId: fleet.apiId, clientId: fleet.clientId, host: fleet.host, ownerId: c.owner,
        workspace, workspaceId: d.workspaceId, name: 'personal', journalUid: c.journalUid,
        image: slot.image, foundry: plan.account, binary: plan.binary
    }, pin.sandboxId);
    if (active.attachmentEpoch !== pin.attachmentEpoch || active.policyHash !== pin.policyHash)
        throw Error('Changed provider binding');
    await verifyDirectPod(readPod, workspace, 'personal', pin.sandboxId, slot.image);
    return pin;
}

export function startRenewals(plan: RenewalPlan, fleet: Fleet, ledger: Store, client: Client) {
    const env = process.env;
    checkPlan(plan, fleet, [env.PLATFORM_PRINCIPAL!]);
    if (env.AZURE_FEDERATED_TOKEN_FILE !== projected || env.AZURE_TENANT_ID !== fleet.tenant ||
        env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Unexpected workload identity');
    const tick = renewal(client.unary, {
        host: plan.account + '.openai.azure.com', port: 443, binary: plan.binary
    }, async () => exchangeFoundry(fleet.tenant, plan.clientId, await readFile(projected, 'utf8')));
    const failed = new Set<string>();
    void watchRenewals(async () => {
        const { owners } = claims(fleet, await ledger.read());
        await Promise.all([...owners.values()].map(async c => {
            const { key } = c;
            try {
                const slot = plan.slots.find(s => s.key === key);
                if (!slot || c.owner === plan.clientId) throw Error();
                const doc = await kube(bindingPath(key));
                if (doc.data.phase !== 'bound') return;
                const target = { ...pinFrom(doc.data), workspace: 'ahp-' + key, sandbox: 'personal' };
                const result = await tick(target, async () => {
                    await client.identity('remote-ahp-admin');
                    await directPin(c, slot, plan, fleet, doc, client, kube);
                });
                if (result) {
                    console.log('Foundry credential confirmed', key, result.version, result.expires);
                    failed.delete(key);
                }
            } catch {
                if (!failed.has(key)) console.error('Foundry renewal unconfirmed', key);
                failed.add(key);
            }
        }));
    }, () => console.error('Renewal assignments unavailable.'));
}
