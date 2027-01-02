import { randomUUID } from 'node:crypto';
import { uuid, provider, runtime, directImage, accountName, runtimePath, defaultDeployment, validateAccess, validateDeployment, type Access } from './identity.mts';
export { runtime, uuid, validateDeployment } from './identity.mts';

export type Slot = Access & {
    ownerId: string; workspace: string; name: string; workspaceId: string; journalUid: string;
    image: string; foundry: string; binary: string; deployment?: string;
};
export const intentLabel = 'ahp-intent';
export function sandboxLabels(slot: Slot, requestId: string) {
    return { [intentLabel]: requestId, 'owner-id': slot.ownerId };
}
export function template(slot: Slot) {
    validateAccess(slot);
    validateDeployment(slot.deployment ?? defaultDeployment);
    if (!directImage.test(slot.image) || typeof slot.foundry !== 'string' || !accountName.test(slot.foundry) ||
        slot.binary !== runtimePath || !uuid.test(slot.journalUid) || !/^ahp-[a-f0-9]{8}$/.test(slot.workspace) ||
        slot.name !== 'personal') throw Error('Invalid sandbox configuration');
    const size = { structValue: { fields: { cpu: { stringValue: '900m' }, memory: { stringValue: '4Gi' } } } };
    return {
        template: { image: slot.image, runtimeClassName: runtime, resources: { fields: { requests: size, limits: size } } },
        providers: [provider],
        command: ['/bin/sh', '-ec', 'mkdir -p /sandbox/home /sandbox/workspace; exec sleep infinity'],
        environment: { HOME: '/sandbox/home' },
        policy: {
            version: 1, landlock: { compatibility: 'hard_requirement' },
            filesystem: {
                readOnly: ['/bin', '/usr', '/lib', '/lib64', '/etc', '/opt', '/proc', '/dev/urandom', '/var/log', '/sys/fs/cgroup'],
                readWrite: ['/sandbox', '/tmp', '/dev/null']
            },
            process: { runAsUser: '1000', runAsGroup: '1000' },
            networkPolicies: {}
        }
    };
}

type Journal = { version: string; requestId?: string; sandboxId?: string };
type RecordInfo = { id: string; name: string; workspace: string; image: string; labels?: Record<string, string> };
export interface Operations {
    read(): Promise<Journal>;
    inventory(): Promise<RecordInfo[]>;
    reserve(version: string, requestId: string): Promise<void>;
    create(requestId: string): Promise<RecordInfo>;
    bind(requestId: string, sandboxId: string): Promise<void>;
    activate(sandboxId: string): Promise<void>;
}

// Only run after the intake service authorized and recorded the owner's POST.
// The durable compare-and-swap is the only transition allowed to issue CreateSandbox.
// After an ambiguous result, inspect the original intent without replaying the request.
export async function reconcile(slot: Slot, ops: Operations) {
    if (!uuid.test(slot.ownerId) || !uuid.test(slot.workspaceId)) throw Error('Invalid owner or workspace');
    const record = await ops.read();
    const list = await ops.inventory();
    if (list.length > 1) throw Error('Unexpected inventory');
    let result = list[0];
    let requestId = record.requestId;
    if (!requestId) {
        if (record.sandboxId || result) throw Error('Unclaimed workspace occupied');
        requestId = randomUUID();
        await ops.reserve(record.version, requestId);
        result = await ops.create(requestId);
    }
    if (!uuid.test(requestId) || !result || !uuid.test(result.id) ||
        result.labels?.['owner-id'] !== slot.ownerId || result.image !== slot.image ||
        result.workspace !== slot.workspace || result.name !== slot.name || result.labels?.[intentLabel] !== requestId ||
        (record.sandboxId && result.id !== record.sandboxId)) throw Error('Reconcile required');
    if (!record.sandboxId) await ops.bind(requestId, result.id);
    await ops.activate(result.id);
}
