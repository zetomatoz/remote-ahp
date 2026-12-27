import { createHash, randomBytes, randomUUID } from 'node:crypto';

/** Only non-secret, serializable data may cross the recovery boundary. */
export type Recovery<Target, Profile> = Readonly<{
    target: Target;
    profile: Profile;
    requestId: string;
    id?: string;
}>;
export type Active<Target, Profile> = Recovery<Target, Profile> & { readonly id: string };
export type GitAccess = 'read' | 'write' | 'close';

export interface ProvisioningGateway<Target, Profile> {
    readonly target: Target;
    profile(signal: AbortSignal): Promise<Profile>;
    /** Validate the saved target, request, sandbox and owner against the live, immutable profile. */
    verify(record: Recovery<Target, Profile>, signal: AbortSignal): Promise<Profile>;
}

export interface SandboxProvider<Target, Profile, Destination> {
    create(request: Recovery<Target, Profile>, signal: AbortSignal): Promise<string>;
    waitUntilRunning(sandbox: Active<Target, Profile>, signal: AbortSignal): Promise<void>;
    checkout(sandbox: Active<Target, Profile>, signal: AbortSignal): Promise<void>;
    /** Receive only the host key verifier. Return a verified, owner-bound destination. */
    start(sandbox: Active<Target, Profile>, verifier: string, signal: AbortSignal): Promise<Destination>;
    /** Reconcile by request ID if create lost its response. Resolve only once deletion is proven. */
    remove(record: Recovery<Target, Profile>, signal: AbortSignal): Promise<void>;
}

/** Personal consent is handled by the provider. No access or refresh token API. */
export interface CredentialProvider {
    status(signal: AbortSignal): Promise<boolean>;
    login(signal: AbortSignal): Promise<string>;
    confirm(code: string, signal: AbortSignal): Promise<void>;
}

export interface EgressProvider<Target, Profile> {
    setAccess(sandbox: Active<Target, Profile>, access: GitAccess, signal: AbortSignal): Promise<void>;
}

export interface ManagedProviders<Target, Profile, Destination> {
    gateway: ProvisioningGateway<Target, Profile>;
    sandbox: SandboxProvider<Target, Profile, Destination>;
    credentials: CredentialProvider;
    egress: EgressProvider<Target, Profile>;
}

export interface ProvisioningHooks<Target, Profile, Destination> {
    signal: AbortSignal;
    report(phase: string): void;
    checkpoint(record: Recovery<Target, Profile>): Promise<void>;
    saveKey(destination: Destination, key: string): Promise<void>;
    rolledBack(): Promise<void>;
}

/** A trusted host composes the providers. Workspace content cannot choose implementations. */
export class ManagedProvisioner<Target, Profile, Destination> {
    private readonly providers: Readonly<ManagedProviders<Target, Profile, Destination>>;

    constructor(providers: ManagedProviders<Target, Profile, Destination>) {
        this.providers = Object.freeze({...providers});
    }

    get credentials() { return this.providers.credentials; }

    profile(signal: AbortSignal) { return this.providers.gateway.profile(signal); }

    private async requireConnection(signal: AbortSignal) {
        if (!await this.credentials.status(signal)) throw Error('Connect the original Managed Git account.');
    }

    readonly egress = {
        grant: async (record: Recovery<Target, Profile>, mode: GitAccess, signal: AbortSignal) => {
            if (!record.id || !['read','write','close'].includes(mode)) throw Error('Invalid Git access request.');
            const sandbox = Object.freeze({...record, id:record.id});
            const profile = await this.providers.gateway.verify(sandbox, signal);
            if (mode !== 'close') await this.requireConnection(signal);
            signal.throwIfAborted();
            await this.providers.egress.setAccess({...sandbox, profile}, mode, signal);
        }
    };

    async remove(record: Recovery<Target, Profile>, signal: AbortSignal): Promise<void> {
        const recovery = Object.freeze({...record});
        const profile = await this.providers.gateway.verify(recovery, signal);
        signal.throwIfAborted();
        await this.providers.sandbox.remove({...recovery, profile}, signal);
    }

    async provision(profile: Profile, hooks: ProvisioningHooks<Target, Profile, Destination>): Promise<void> {
        const {signal, report} = hooks;
        const {gateway, sandbox, egress} = this.providers;
        signal.throwIfAborted();
        const request = {target:gateway.target, profile, requestId:randomUUID()};
        const approved = await gateway.verify(request, signal);
        await this.requireConnection(signal);
        let recovery: Recovery<Target, Profile> = Object.freeze({...request, profile:approved});
        signal.throwIfAborted();
        await hooks.checkpoint(recovery);
        try {
            report('creating the approved sandbox');
            signal.throwIfAborted();
            const id = await sandbox.create(recovery, signal);
            if (!id) throw Error('Missing sandbox ID.');
            const active = Object.freeze({...recovery, id});
            recovery = active;
            await hooks.checkpoint(active);
            signal.throwIfAborted();
            await sandbox.waitUntilRunning(active, signal);
            report('checking out the approved repository in the sandbox');
            signal.throwIfAborted();
            await egress.setAccess(active, 'read', signal);
            signal.throwIfAborted();
            await sandbox.checkout(active, signal);
            signal.throwIfAborted();
            await egress.setAccess(active, 'close', signal);
            signal.throwIfAborted();
            report('starting Agent Host with Git access closed');
            const key = randomBytes(32).toString('hex');
            const verifier = createHash('sha256').update(key).digest('hex');
            const destination = await sandbox.start(active, verifier, signal);
            signal.throwIfAborted();
            await hooks.saveKey(destination, key);
            signal.throwIfAborted();
        } catch (error) {
            // A cancelled editor operation must still revoke access and reconcile uncertain creates.
            // A slow revoke must not consume the deletion deadline.
            if (recovery.id) await this.egress.grant(recovery, 'close', AbortSignal.timeout(60000)).catch(() => {});
            try { await this.remove(recovery, AbortSignal.timeout(60000)); await hooks.rolledBack(); }
            catch { throw Error('Managed setup interrupted. Use Sandboxes to reconcile and remove this workspace.'); }
            throw error;
        }
    }
}
