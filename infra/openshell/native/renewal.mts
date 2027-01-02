// Stock OpenShell provider updates. This module never creates or attaches a provider.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { wire } from './wire.mts';
import { provider, key } from '../identity.mts';
export { provider, key };
export const path = '/openai/v1/responses';
export type Destination = { host: string; port: number; binary: string };
export type Pin = {
    sandboxId: string; providerId: string; attachmentEpoch: string; profileVersion: string; policyHash: string;
};
export type Target = Pin & { workspace: string; sandbox: string };
export type Token = { value: string; expires: number };
type Result = Record<string, any>;
type RenewalMethod = 'GetProviderProfile' | 'GetProvider' | 'GetSandboxProviderStatus' | 'UpdateProvider';
export type Call = (method: RenewalMethod, request: object) => Promise<Result>;

function check(ok: unknown, message: string): asserts ok {
    if (!ok) throw Error(message);
}
const revision = (x: unknown) => typeof x === 'string' && /^[1-9]\d*$/.test(x);
export function profilePolicy(destination: Destination) {
    const { host, port, binary } = destination;
    return {
        id: provider, category: 1,
        credentials: [{
            name: 'access_token', envVars: [key], required: true, stablePlaceholder: true,
            authStyle: 'bearer', headerName: 'Authorization'
        }],
        endpoints: [{
            host, port, path, protocol: 'rest', enforcement: 1,
            rules: [{ allow: { method: 'POST', path } }]
        }],
        binaries: [{ path: binary }]
    };
}
export function verifyProfile(bytes: Buffer, version: string, destination: Destination) {
    const schema = wire('Profile');
    const profile = schema.decode(bytes);
    // Reject unknown fields (e.g. a token grant, TLS override or another credential binding).
    const { displayName, ...policy } = profile;
    check(schema.encode(profile).equals(bytes) && same(policy, {
        ...profilePolicy(destination), source: 'user', scope: 'workspace', resourceVersion: version
    }), 'Unexpected Foundry profile');
    return displayName;
}

function inspect(p: Result, t: Target) {
    const m = p?.metadata;
    check(m?.id === t.providerId && m.name === provider && m.workspace === t.workspace && revision(m.resourceVersion)
        && p.type === provider && p.profileWorkspace === t.workspace && !Object.keys(p.config ?? {}).length,
        'Unexpected provider identity');
    const times = p.credentialExpirationTimes ?? {};
    const seconds = times[key]?.seconds;
    check(!Object.keys(times).length || (Object.keys(times).length === 1 && revision(seconds)
        && Number.isSafeInteger(Number(seconds))), 'Unexpected provider expiration');
    return { version: m.resourceVersion as string, expires: Number(seconds ?? 0) };
}

function verifyReceipt(r: Result, t: Target, version: string) {
    const d = r?.desired;
    check(r?.receiptId && r.workspace === t.workspace && r.provider === provider &&
        d?.sandboxId === t.sandboxId && d.sandbox === t.sandbox && d.providerId === t.providerId &&
        d.attachmentEpoch === t.attachmentEpoch && d.policyHash === t.policyHash &&
        d.providerResourceVersion === version && revision(d.configRevision) && revision(d.providerEnvRevision),
        'Unexpected provider receipt');
}
function installed(s: Result) {
    const d = s.receipt.desired, o = s.observed;
    return s.state === 3 && !s.reason && s.networkInstanceId && o?.sessionId && o.processInstanceId && !o.reason &&
        o.credentialsInstalled && o.policyActive && o.launchEnvironmentInstalled &&
        o.attachmentEpoch === d.attachmentEpoch && o.policyHash === d.policyHash &&
        o.configRevision === d.configRevision && o.providerEnvRevision === d.providerEnvRevision;
}

// Connector-side readiness is read-only. Never launch against an inert bootstrap
// credential or treat an update receipt as proof that the supervisor applied it.
export async function checkInstallation(call: Call, target: Target) {
    const { workspace, sandbox } = target, workspaceScope = { workspace };
    const read = async () => inspect((await call('GetProvider', { workspaceScope, name: provider })).provider, target);
    const end = Date.now() + 40000;
    let current = await read();
    for (; ;) {
        const { status } = await call('GetSandboxProviderStatus', { workspaceScope, sandbox, provider });
        // Rotation can commit between the two reads. Only accept the new
        // revision after independently confirming it on the same provider.
        if (status?.receipt?.desired?.providerResourceVersion !== current.version) current = await read();
        verifyReceipt(status?.receipt, target, current.version);
        check(current.expires > nowSeconds(), 'Credential expired');
        if (installed(status)) return;
        // A connector health probe during installation must not kill a running
        // conversation. Wait only on a verified pending/activating receipt.
        check((status.state === 1 || status.state === 2) && Date.now() < end, 'Credential not installed');
        await sleep(500);
    }
}

export type Renewal = { version: string; expires: number; updated: boolean };
export const nowSeconds = () => Math.floor(Date.now() / 1000);

// A single controller serves all authorized workspaces. No tokens, timers or readiness
// flags need to survive restart. Re-read the provider and its live receipt before writing.
export function renewal(call: Call, destination: Destination, issue: () => Promise<Token>,
    ahead = 300, now = nowSeconds) {
    let cached: Token | undefined, issuing: Promise<Token> | undefined;
    let retry = 0;
    const due = new Map<string, number>();
    const busy = new Set<string>();
    async function token() {
        if (cached && cached.expires > now() + ahead) return cached;
        check(now() >= retry, 'Exchange backing off');
        return issuing ??= issue().then(fresh => {
            check(fresh.value && Number.isSafeInteger(fresh.expires) && fresh.expires > now() + ahead,
                'Insufficient token lifetime');
            return cached = fresh;
        }).catch(() => {
            retry = now() + Math.min(15, ahead);
            throw Error('Foundry exchange unavailable');
        }).finally(() => { issuing = undefined; });
    }
    async function reconcile(t: Target): Promise<Renewal> {
        const { workspace, sandbox } = t, workspaceScope = { workspace };
        const watch = { workspaceScope, sandbox, provider };
        const current = inspect((await call('GetProvider', { workspaceScope, name: provider })).provider, t);
        check(current.expires <= now() + 86400, 'Unexpected token lifetime');
        verifyProfile((await call('GetProviderProfile', { workspaceScope, id: provider })).profile,
            t.profileVersion, destination);
        const { status } = await call('GetSandboxProviderStatus', watch);
        verifyReceipt(status?.receipt, t, current.version);
        // A failed exchange must not prevent recovery after OpenShell withholds an expired credential.
        const expired = current.expires > 0 && current.expires <= now();
        check(installed(status) || (expired && status.state === 4 && status.reason === 13),
            'Supervisor preflight failed');
        if (current.expires > now() + ahead) return { ...current, updated: false };
        const fresh = await token();
        const result = await call('UpdateProvider', {
            workspaceScope, requestId: randomUUID(),
            provider: {
                metadata: { id: t.providerId, name: provider, workspace, resourceVersion: current.version },
                type: provider, profileWorkspace: workspace, credentials: { [key]: fresh.value }
            },
            credentialExpirationTimes: { [key]: { seconds: fresh.expires } }
        }).catch(() => { throw Error('Provider update unconfirmed'); });
        const saved = inspect(result.provider, t);
        const receipt = result.targetReceipts?.[0];
        check(saved.version !== current.version && saved.expires === fresh.expires &&
            result.targetReceipts?.length === 1 && result.mutationId && receipt.mutationId === result.mutationId &&
            receipt.kind === 3, 'Unconfirmed provider update');
        verifyReceipt(receipt, t, saved.version);
        const deadline = Date.now() + 40000;
        while (Date.now() < deadline) {
            const { status: s } = await call('GetSandboxProviderStatus', { ...watch, receiptId: receipt.receiptId });
            check(same(s?.receipt, receipt), 'Changed activation receipt');
            if (installed(s) && saved.expires > now()) return { ...saved, updated: true };
            check(s.state === 1 || s.state === 2, 'Supervisor withheld credentials');
            await sleep(1000);
        }
        throw Error('Activation unconfirmed');
    }
    return async (target: Target, authorize: () => Promise<void>) => {
        const id = target.sandboxId;
        if (busy.has(id) || now() < (due.get(id) ?? 0)) return;
        busy.add(id);
        try {
            check(now() >= retry, 'Exchange backing off');
            await authorize();
            const result = await reconcile(target);
            due.set(id, result.expires - ahead);
            return result;
        } finally {
            busy.delete(id);
        }
    };
}

// Run separately from first-use reconciliation so a slow or completed creation
// cannot suppress renewal. Each scan re-evaluates the allowlist and authorization.
export async function watchRenewals(scan: () => Promise<void>, unavailable: () => void) {
    for (; ;) {
        try { await scan(); }
        catch { unavailable(); }
        await sleep(4000);
    }
}
