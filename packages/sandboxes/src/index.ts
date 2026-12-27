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

export interface SandboxLifecycle<Target, Profile, Destination> {
    create(request: Recovery<Target, Profile>, signal: AbortSignal): Promise<string>;
    waitUntilRunning(sandbox: Active<Target, Profile>, signal: AbortSignal): Promise<void>;
    /** Receive only the host key verifier. Return a verified, owner-bound destination. */
    start(sandbox: Active<Target, Profile>, verifier: string, signal: AbortSignal): Promise<Destination>;
    /** Reconcile by request ID if create lost its response. Resolve only once deletion is proven. */
    remove(record: Recovery<Target, Profile>, signal: AbortSignal): Promise<void>;
}

/** Original Git-capable sandbox contract. Empty plans need only the lifecycle. */
export interface SandboxProvider<Target, Profile, Destination> extends SandboxLifecycle<Target, Profile, Destination> {
    checkout(sandbox: Active<Target, Profile>, signal: AbortSignal): Promise<void>;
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

interface InferenceProviders<Profile> {
    /** Only when model access needs a personal connection. Independent of checkout and Git grants. */
    inferenceCredentials?(approved: Profile): CredentialProvider | undefined;
}

/** Existing providers always require Git, including when consent or a dependency is unavailable. */
export interface ManagedProviders<Target, Profile, Destination> extends InferenceProviders<Profile> {
    gateway: ProvisioningGateway<Target, Profile>;
    sandbox: SandboxProvider<Target, Profile, Destination>;
    credentials: CredentialProvider;
    egress: EgressProvider<Target, Profile>;
}

export type CheckoutPlan<Target, Profile> =
    | { kind: 'none' }
    | {
        kind: 'git';
        credentials: CredentialProvider;
        egress: EgressProvider<Target, Profile>;
        checkout(sandbox: Active<Target, Profile>, signal: AbortSignal): Promise<void>;
    };

export interface PlannedProviders<Target, Profile, Destination> extends InferenceProviders<Profile> {
    gateway: ProvisioningGateway<Target, Profile>;
    sandbox: SandboxLifecycle<Target, Profile, Destination>;
    /** Select capabilities only from the gateway's verified profile. */
    checkoutPlan(approved: Profile): CheckoutPlan<Target, Profile>;
}

type Providers<T, P, D> = ManagedProviders<T, P, D> | PlannedProviders<T, P, D>;

export interface ProvisioningHooks<Target, Profile, Destination> {
    signal: AbortSignal;
    report(phase: string): void;
    checkpoint(record: Recovery<Target, Profile>): Promise<void>;
    saveKey(destination: Destination, key: string): Promise<void>;
    rolledBack(): Promise<void>;
}

/** A trusted host composes the providers. Workspace content cannot choose implementations. */
export class ManagedProvisioner<Target, Profile, Destination> {
    private readonly providers: Readonly<Providers<Target, Profile, Destination>>;

    constructor(providers: Providers<Target, Profile, Destination>) {
        this.providers = Object.freeze({...providers});
    }

    // Preserve the pre-review consent API for the original Git-only composition.
    get credentials() {
        if (!('credentials' in this.providers)) throw Error('No platform-wide Git connection.');
        return this.providers.credentials;
    }

    private plan(profile: Profile): CheckoutPlan<Target, Profile> {
        const providers = this.providers;
        const plan: CheckoutPlan<Target, Profile> = 'checkoutPlan' in providers ? providers.checkoutPlan(profile) : {
            kind: 'git', credentials: providers.credentials, egress: providers.egress,
            checkout: providers.sandbox.checkout.bind(providers.sandbox)
        };
        if (plan?.kind === 'none') return plan;
        if (plan?.kind !== 'git' || typeof plan.credentials?.status !== 'function' ||
            typeof plan.egress?.setAccess !== 'function' || typeof plan.checkout !== 'function') {
            throw Error('Invalid Managed checkout plan.');
        }
        return plan;
    }

    profile(signal: AbortSignal) { return this.providers.gateway.profile(signal); }

    inferenceCredentials(approved: Profile) {
        return this.providers.inferenceCredentials?.(approved);
    }

    private async requireConnection(credentials: CredentialProvider, signal: AbortSignal) {
        if (!await credentials.status(signal)) throw Error('Connect the original Managed Git account.');
    }

    readonly egress = {
        grant: async (record: Recovery<Target, Profile>, mode: GitAccess, signal: AbortSignal) => {
            if (!record.id || !['read','write','close'].includes(mode)) throw Error('Invalid Git access request.');
            const sandbox = Object.freeze({...record, id:record.id});
            const profile = await this.providers.gateway.verify(sandbox, signal);
            const plan = this.plan(profile);
            if (plan.kind !== 'git') throw Error('Git access unavailable for this workspace.');
            if (mode !== 'close') await this.requireConnection(plan.credentials, signal);
            signal.throwIfAborted();
            await plan.egress.setAccess({...sandbox, profile}, mode, signal);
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
        const {gateway, sandbox} = this.providers;
        signal.throwIfAborted();
        const request = {target:gateway.target, profile, requestId:randomUUID()};
        const approved = await gateway.verify(request, signal);
        const plan = this.plan(approved);
        if (plan.kind === 'git') await this.requireConnection(plan.credentials, signal);
        const inference = this.inferenceCredentials(approved);
        if (inference) {
            signal.throwIfAborted();
            report('checking the approved model connection');
            if (!await inference.status(signal)) throw Error('Connect the original Managed model account.');
        }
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
            signal.throwIfAborted();
            if (plan.kind === 'git') {
                report('checking out the approved repository in the sandbox');
                signal.throwIfAborted();
                await plan.egress.setAccess(active, 'read', signal);
                signal.throwIfAborted();
                await plan.checkout(active, signal);
                signal.throwIfAborted();
                await plan.egress.setAccess(active, 'close', signal);
                signal.throwIfAborted();
            }
            report(plan.kind === 'git' ? 'starting Agent Host with Git access closed' : 'starting Agent Host');
            signal.throwIfAborted();
            const key = randomBytes(32).toString('hex');
            const verifier = createHash('sha256').update(key).digest('hex');
            const destination = await sandbox.start(active, verifier, signal);
            signal.throwIfAborted();
            await hooks.saveKey(destination, key);
            signal.throwIfAborted();
        } catch (error) {
            // A cancelled editor operation must still revoke access and reconcile uncertain creates.
            // A slow revoke must not consume the deletion deadline.
            if (plan.kind === 'git' && recovery.id) await this.egress.grant(recovery, 'close', AbortSignal.timeout(60000)).catch(() => {});
            try { await this.remove(recovery, AbortSignal.timeout(60000)); await hooks.rolledBack(); }
            catch { throw Error('Managed setup interrupted. Use Sandboxes to reconcile and remove this workspace.'); }
            throw error;
        }
    }
}
