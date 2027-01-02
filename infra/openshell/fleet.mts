import { randomUUID } from 'node:crypto';
import { uuid, validateAccess, type Access } from './identity.mts';

type Capacity = { key: string; principal: string; journalUid: string };
export type Fleet = Access & { capacity: Capacity[]; claimsUid: string };
export type Claim = Capacity & { owner: string; tenant: string; intent: string };
type Claims = { uid: string; version: string; data: Record<string, string> };
export interface Store {
    read(): Promise<Claims>;
    reserve(version: string, claim: Claim): Promise<boolean>;
}

export function validate(config: Fleet) {
    validateAccess(config);
    const ids = [config.tenant, config.apiId, config.clientId, config.claimsUid,
    ...config.capacity.flatMap(c => [c.principal, c.journalUid])];
    if (!ids.every(x => typeof x === 'string' && uuid.test(x)) || new Set(ids).size !== ids.length ||
        !config.capacity.length || !config.capacity.every(c => /^[0-9a-f]{8}$/.test(c.key)) ||
        new Set(config.capacity.map(c => c.key)).size !== config.capacity.length) throw Error('Invalid fleet');
}

export function claims(config: Fleet, record: Claims) {
    if (record.uid !== config.claimsUid || !record.version) throw Error('Claims replaced');
    const owners = new Map<string, Claim>();
    const keys = new Set<string>();
    const intents = new Set<string>();
    for (const [owner, encoded] of Object.entries(record.data)) {
        const c: Claim = JSON.parse(encoded);
        const unit = config.capacity.find(x => x.key === c.key);
        if (!unit || Object.keys(c).length !== 6 || !uuid.test(owner) || c.owner !== owner || c.tenant !== config.tenant ||
            !uuid.test(c.intent) || intents.has(c.intent) || c.principal !== unit.principal ||
            c.journalUid !== unit.journalUid || keys.has(c.key)) throw Error('Invalid binding');
        intents.add(c.intent);
        keys.add(c.key);
        owners.set(owner, c);
    }
    return { owners, keys };
}

// A resourceVersion precondition prevents simultaneous requests from allocating
// the same slot twice or allocating two slots for the same owner.
export async function allocate(config: Fleet, store: Store, owner: string, action: 'select' | 'GET' | 'POST') {
    if (!uuid.test(owner)) throw Error();
    for (let count = 0; count < 8; count++) {
        const record = await store.read();
        const { owners, keys } = claims(config, record);
        const existing = owners.get(owner);
        if (existing) return 'worker-' + existing.key;
        if (action !== 'POST') return 'unassigned';
        const unit = config.capacity.find(c => !keys.has(c.key));
        if (!unit) return 'full';
        const claim = { ...unit, owner, tenant: config.tenant, intent: randomUUID() };
        if (await store.reserve(record.version, claim)) return 'worker-' + unit.key;
    }
    throw Error('Reservation contention');
}

export interface WorkspaceOps {
    inspect(): Promise<{ id: string; name: string; labels?: Record<string, string> } | undefined>;
    create(): Promise<void>;
    members(): Promise<{ principalSubject: string; role: number }[]>;
    admit(): Promise<void>;
    mark(before: string, after: string, workspaceId?: string): Promise<void>;
}
export async function prepareWorkspace(c: Claim, phase: string, workspaceId: string | undefined, ops: WorkspaceOps) {
    // Preserve both immutable IDs, even across an ambiguous create or admission.
    if (phase === 'member-intent' ? !workspaceId || !uuid.test(workspaceId) :
        workspaceId !== undefined || !['free', 'workspace-intent'].includes(phase)) throw Error('Invalid workspace state');
    if (phase === 'free') {
        if (await ops.inspect()) throw Error('Unexpected workspace');
        await ops.mark('free', 'workspace-intent');
        await ops.create();
        phase = 'workspace-intent';
    }
    const w = await ops.inspect();
    if (!w || w.name !== 'ahp-' + c.key || !uuid.test(w.id) || w.labels?.['ahp-claim'] !== c.intent ||
        (workspaceId && workspaceId !== w.id)) throw Error('Workspace reconciliation required');
    if (phase === 'workspace-intent') {
        if ((await ops.members()).length) throw Error('Unexpected workspace members');
        await ops.mark(phase, 'member-intent', w.id);
        await ops.admit();
        phase = 'member-intent';
    }
    const members = await ops.members();
    if (phase !== 'member-intent' || members.length !== 1 || members[0].principalSubject !== c.principal ||
        members[0].role !== 1) throw Error('Unexpected membership');
    await ops.mark('member-intent', 'empty', w.id);
}
