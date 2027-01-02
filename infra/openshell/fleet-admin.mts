// No inbound socket, developer headers, Graph permissions or guest forwarding.
// The provisioner uses mTLS for OpenShell and workload federation for Foundry.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { uuid } from './first-use.mts';
import { platformClient } from './cluster-rpc.mts';
import { claims, prepareWorkspace, validate, type Fleet, type Claim } from './fleet.mts';
import { add, bindingPath, kube, read, store, test } from './fleet-store.mts';
import { startRenewals, type RenewalPlan } from './fleet-renewal.mts';
import { bootstrap } from './native/bootstrap.mts';

const config: Fleet = JSON.parse(read('/etc/ahp/fleet.json'));
validate(config);
const client = platformClient(config.tenant);
const ledger = store(config);
async function reconcile(c: Claim, plan: RenewalPlan) {
    const workspace = 'ahp-' + c.key, workspaceScope = { workspace };
    const path = bindingPath(c.key);
    let doc = await kube(path);
    const { data: d } = doc;
    if (doc.metadata.uid !== c.journalUid || d.tenant !== c.tenant || d.workspace !== workspace || d.name !== 'personal' ||
        (d.phase === 'free' ? d.ownerId || d.claim || d.memberIntent || d.requestId || d.sandboxId :
            d.ownerId !== c.owner || d.claim !== c.intent || !uuid.test(d.memberIntent))) throw Error();
    if (['empty', 'intent', 'bound'].includes(d.phase)) return;
    await client.identity('remote-ahp-admin');
    await prepareWorkspace(c, d.phase, d.workspaceId, {
        async inspect() {
            try {
                const result = await client.unary('GetWorkspace', { name: workspace });
                if (!result.workspace?.metadata) throw Error();
                return result.workspace.metadata;
            } catch (error: any) {
                if (error.code === 5) return undefined;
                throw error;
            }
        },
        async create() {
            await client.unary('CreateWorkspace',
                { name: workspace, labels: { 'ahp-claim': c.intent }, requestId: c.intent });
        },
        async members() {
            const result = await client.unary('ListWorkspaceMembers', { workspaceScope, pageSize: 2 });
            if (result.nextPageToken) throw Error();
            return result.members ?? [];
        },
        async admit() {
            await client.unary('AddWorkspaceMember', {
                workspaceScope, principalSubject: c.principal, role: 1, requestId: doc.data.memberIntent
            });
        },
        async mark(before, after, id) {
            const patch = [test('/metadata/uid', c.journalUid), test('/metadata/resourceVersion', doc.metadata.resourceVersion),
            test('/data/phase', before), add('/data/phase', after)];
            if (before === 'free') patch.push(add('/data/ownerId', c.owner), add('/data/claim', c.intent), add('/data/memberIntent', randomUUID()));
            if (id) patch.push(add('/data/workspaceId', id));
            if (after === 'empty') {
                const slot = plan.slots.find(s => s.key === c.key);
                if (!slot || c.owner === plan.clientId || doc.data.providerId) throw Error();
                const inventory = await client.unary('ListSandboxes', { workspaceScope, pageSize: 1 });
                if (inventory.nextPageToken || inventory.sandboxes?.length) throw Error();
                const prepared = await bootstrap(client, workspace, {
                    host: plan.account + '.openai.azure.com', port: 443, binary: plan.binary
                }, c.intent);
                patch.push(add('/data/providerId', prepared.providerId), add('/data/profileVersion', prepared.profileVersion),
                    add('/data/foundry', plan.account), add('/data/image', slot.image));
            }
            doc = await kube(path, patch);
            console.log('Workspace transition', after);
        }
    });
}
async function main() {
    await client.identity('remote-ahp-admin');
    console.log('Private provisioner identity verified.');
    const plan: RenewalPlan = JSON.parse(read('/etc/ahp/renewal.json'));
    startRenewals(plan, config, ledger, client);
    const done = new Set<string>();
    const blocked = new Set<string>();
    for (; ;) {
        try {
            const { owners } = claims(config, await ledger.read());
            for (const claim of owners.values()) {
                if (done.has(claim.intent)) continue;
                try { await reconcile(claim, plan); done.add(claim.intent); }
                catch {
                    if (!blocked.has(claim.intent)) console.error('Inspect workspace intent', claim.key);
                    blocked.add(claim.intent);
                }
            }
        } catch { console.error('Workspace claims unavailable.'); }
        await delay(4000);
    }
}
main().catch(() => { console.error('Provisioner configuration or identity unavailable.'); process.exit(1); });
