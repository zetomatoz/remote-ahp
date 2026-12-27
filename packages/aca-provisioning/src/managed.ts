// Operator-managed ACA. No Azure management credential, Git transport, SDK or editor dependency.
import { ManagedProvisioner, type ManagedProviders, type Active, type Recovery,
    type CredentialProvider, type GitAccess, type EgressProvider, type SandboxProvider,
    type ProvisioningGateway } from '@remote-ahp/sandboxes';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { assignment, validatePlan, type Assignment, type Route } from './assignment.js';
import { check, fields, guid } from './validation.js';

export type ManagedTarget = Readonly<{ endpoint: string; apiId: string }>;
export type ManagedFoundry = Readonly<{account: string; deployment: string} & (
    {identityResourceId: string} | {authentication: 'delegated'; applicationId: string}
)>;
export type ManagedProfile = Readonly<{
    tenant: string; owner: string; region: string; group: string; disk: string; repository: string;
    network: 'public' | 'private'; ip?: string; domain?: string;
    hours: number; cpu: number; memoryGiB: number;
    /** The gateway selects one egress mechanism. Neither variant supplies a token to the caller. */
    foundry?: ManagedFoundry;
}>;
export type ManagedRecovery = Recovery<ManagedTarget, ManagedProfile>;
type Sandbox = Active<ManagedTarget, ManagedProfile>;
type GatewayToken = (signal: AbortSignal) => Promise<string>;

const uuid = (value: unknown): value is string => typeof value === 'string' && guid.test(value);
const resource = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/([a-z0-9_.-]+)\/providers\/Microsoft\.App\/sandboxGroups\/([a-z0-9-]+)$/i;
const repo = /^https:\/\/dev\.azure\.com\/[a-zA-Z0-9][\w.-]{0,63}\/[a-zA-Z0-9][\w.-]{0,127}\/_git\/[a-zA-Z0-9][\w.-]{0,127}$/;
const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function managedTarget(endpoint: string, apiId: string): ManagedTarget {
    try {
        const url = new URL(endpoint);
        check(typeof endpoint === 'string' && url.protocol === 'https:' && !url.port && host.test(url.hostname) &&
            url.hostname.length <= 253 && endpoint === url.origin + '/enterprise' && uuid(apiId));
        return Object.freeze({endpoint, apiId: apiId.toLowerCase()});
    } catch {
        throw Error('Use a trusted HTTPS gateway ending in /enterprise and its application ID.');
    }
}

function route(p: ManagedProfile): Route {
    return p.network === 'public' ? {network:'public'} : {network:'private', ip:p.ip!, domain:p.domain!};
}
function validate(p: ManagedProfile) {
    fields(p, ['tenant','owner','region','group','disk','repository','network','ip','domain','hours','cpu','memoryGiB','foundry']);
    const match = typeof p.group === 'string' && resource.exec(p.group);
    check(match && uuid(p.tenant) && uuid(p.owner) && uuid(p.disk) && typeof p.region === 'string' &&
        typeof p.repository === 'string' && repo.test(p.repository) && !p.repository.includes('..') &&
        [p.hours,p.cpu,p.memoryGiB].every(x => Number.isSafeInteger(x) && x > 0 && x <= 1024));
    check(p.network === 'public' ? !('ip' in p) && !('domain' in p) :
        p.network === 'private' && typeof p.domain === 'string' && typeof p.ip === 'string');
    validatePlan({subscriptionId:match[1],resourceGroup:match[2],sandboxGroup:match[3],region:p.region},
        {tenantId:p.tenant,objectId:p.owner},route(p));
    if (p.foundry === undefined) return Object.freeze({...p});
    check(p.foundry && typeof p.foundry === 'object');
    const {account, deployment} = p.foundry;
    check(typeof account === 'string' && account !== 'none' && /^[a-z][a-z0-9]{2,40}$/.test(account) &&
        typeof deployment === 'string' && deployment !== 'none' && /^[\w][\w.-]{0,63}$/.test(deployment));
    if ('authentication' in p.foundry) {
        fields(p.foundry, ['account','deployment','authentication','applicationId']);
        const {authentication, applicationId} = p.foundry;
        check(authentication === 'delegated' && uuid(applicationId));
        return Object.freeze({...p, foundry:Object.freeze({account, deployment, authentication, applicationId})});
    }
    fields(p.foundry, ['account','deployment','identityResourceId']);
    const {identityResourceId} = p.foundry;
    // Only a local identity name may vary. Neither the API origin nor an arbitrary ARM scope is configurable.
    const prefix = '/subscriptions/' + match[1] + '/resourceGroups/' + match[2] +
        '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/';
    check(typeof identityResourceId === 'string' && identityResourceId.toLowerCase().startsWith(prefix.toLowerCase()) &&
        /^[a-z0-9][a-z0-9_-]{2,127}$/i.test(identityResourceId.slice(prefix.length)));
    return Object.freeze({...p, foundry:Object.freeze({account, deployment, identityResourceId})});
}

async function json(response: Response) {
    // Bound even chunked responses. Never surface HTTP bodies, headers or sign-in links on errors.
    const reader = response.body?.getReader();
    check(reader);
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
        for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            length += value.length;
            check(length <= 65536);
            parts.push(value);
        }
        return JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch { throw Error('Invalid managed gateway response.'); }
    finally { await reader.cancel().catch(() => {}); }
}

class GatewayUnavailable extends Error {}

class ApimGateway implements ProvisioningGateway<ManagedTarget, ManagedProfile> {
    readonly target: ManagedTarget;
    private pinned?: ManagedProfile;
    constructor(target: ManagedTarget, private readonly token: GatewayToken) {
        this.target = managedTarget(target.endpoint,target.apiId);
    }

    async call(signal: AbortSignal, method: string, path: string, allowed: number[],
        headers: Record<string,string> = {}) {
        signal.throwIfAborted();
        const token = await this.token(signal);
        signal.throwIfAborted();
        check(typeof token === 'string' && /^[!-~]{1,32768}$/.test(token));
        let response: Response;
        try {
            response = await fetch(this.target.endpoint + path, {
                method, redirect:'error', cache:'no-store', credentials:'omit',
                signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
                headers: {Authorization:'Bearer '+token, Accept:'application/json',
                    ...(this.pinned && {'X-Expected-Owner':this.pinned.owner}), ...headers}
            });
        } catch {
            signal.throwIfAborted();
            throw new GatewayUnavailable('Managed gateway unavailable. Check the endpoint and network.');
        }
        if (!allowed.includes(response.status)) {
            await response.body?.cancel().catch(() => {});
            if ([401,403].includes(response.status)) throw Error('Managed access denied. Check your account and permissions.');
            if (method === 'GET' && [408,502,503,504].includes(response.status)) throw new GatewayUnavailable('Managed gateway unavailable.');
            throw Error('Managed operation failed (HTTP ' + response.status + ').');
        }
        return response;
    }

    async profile(signal: AbortSignal): Promise<ManagedProfile> {
        const p = validate(await json(await this.call(signal,'GET','/profile',[200])));
        if (p.foundry && 'applicationId' in p.foundry) check(p.foundry.applicationId.toLowerCase() !== this.target.apiId);
        check(!this.pinned || isDeepStrictEqual(this.pinned,p));
        return this.pinned = p;
    }

    inferenceCredentials(approved: ManagedProfile) {
        check(this.pinned && isDeepStrictEqual(this.pinned, approved));
        if (approved.foundry && 'applicationId' in approved.foundry) return new CredentialManager(this, '/foundry');
    }

    async verify(r: ManagedRecovery, signal: AbortSignal): Promise<ManagedProfile> {
        check(isDeepStrictEqual(r.target,this.target) && uuid(r.requestId) && (r.id === undefined || uuid(r.id)));
        const approved = validate(r.profile);
        check(isDeepStrictEqual(approved,await this.profile(signal)));
        return approved;
    }
}

/** A failed owner check or token exchange can require explicit browser reauthorization. */
export class FoundryConnectionError extends Error {
    constructor(readonly status: number) { super('Managed Foundry connection unverified.'); }
}

class CredentialManager implements CredentialProvider {
    constructor(private readonly gateway: ApimGateway, private readonly path: '/git' | '/foundry') {}

    async status(signal: AbortSignal): Promise<boolean> {
        const response = await this.gateway.call(signal,'GET',this.path,this.path === '/foundry' ? [200,403,502] : [200]);
        if (response.status !== 200) {
            await response.body?.cancel().catch(() => {});
            throw new FoundryConnectionError(response.status);
        }
        const result = await json(response);
        if (this.path === '/foundry') fields(result,['connected']);
        check(typeof result?.connected === 'boolean');
        return result.connected;
    }

    async login(signal: AbortSignal): Promise<string> {
        const data = await json(await this.gateway.call(signal,'POST',this.path+'/login',[200]));
        if (this.path === '/foundry') fields(data,['loginLink']);
        try {
            const url = new URL(data.loginLink);
            check(!url.username && !url.password && !url.hash && !url.port && url.protocol === 'https:' &&
                url.href === data.loginLink && /^\?data=[A-Za-z0-9_./%+=~-]+$/.test(url.search) &&
                ((/^logic-apis-[a-z0-9-]+\.consent\.azure-apim\.net$/.test(url.hostname) && url.pathname === '/login') ||
                (url.hostname === 'authorization-manager.consent.azure-apim.net' &&
                    /^\/redirect\/apim\/[\w-]+\/login$/.test(url.pathname))));
            return url.href;
        } catch { throw Error('The gateway did not return a trusted Microsoft consent link.'); }
    }

    async confirm(code: string, signal: AbortSignal): Promise<void> {
        check(typeof code === 'string' && /^[\w.-]{8,256}$/.test(code));
        await this.gateway.call(signal,'POST',this.path+'/confirm',[204],{'X-Consent-Code':code});
    }
}

function headers(r: ManagedRecovery) {
    check(uuid(r.requestId));
    return {'X-Workspace-Request':r.requestId};
}

function path(r: Sandbox) {
    check(uuid(r.id));
    return '/sandboxes/'+r.id;
}

class AcaEgress implements EgressProvider<ManagedTarget, ManagedProfile> {
    constructor(private readonly gateway: ApimGateway) {}

    async setAccess(r: Sandbox, mode: GitAccess, signal: AbortSignal) {
        check(['read','write','close'].includes(mode));
        await this.gateway.call(signal,'POST',path(r)+'/git/'+mode,[204],headers(r));
    }
}

class AcaSandboxes implements SandboxProvider<ManagedTarget, ManagedProfile, Assignment> {
    constructor(private readonly gateway: ApimGateway) {}

    private async poll(signal: AbortSignal, ready: () => Promise<boolean>, seconds = 300) {
        const deadline = performance.now() + seconds * 1000;
        while (performance.now() < deadline) {
            if (await ready()) return;
            await pause(2500,undefined,{signal});
        }
        throw Error('Timed out waiting for the managed sandbox.');
    }

    async remove(r: ManagedRecovery, signal: AbortSignal): Promise<void> {
        const requestHeaders = headers(r);
        let id = r.id;
        if (id === undefined) {
            // A response may have been lost after ACA accepted create. Never replay a billable request.
            const result = await json(await this.gateway.call(signal,'GET','/requests/'+r.requestId,[200]));
            id = result?.id;
        }
        check(uuid(id));
        const resource = '/sandboxes/'+id;
        const response = await this.gateway.call(signal,'DELETE',resource,[204,410],requestHeaders);
        if (response.status === 204) await this.poll(signal,async () =>
            (await this.gateway.call(signal,'GET',resource,[200,410],requestHeaders)).status === 410);
    }

    async create(r: ManagedRecovery, signal: AbortSignal): Promise<string> {
        const {foundry} = r.profile;
        const created = await json(await this.gateway.call(signal,'POST','/sandboxes',[201],{
            ...headers(r),
            ...(foundry && {
                'X-Expected-Foundry':foundry.account + '/' + foundry.deployment,
                'X-Expected-Foundry-Identity':'applicationId' in foundry ? 'delegated/'+foundry.applicationId : foundry.identityResourceId
            })
        }));
        check(uuid(created?.id));
        return created.id;
    }

    async waitUntilRunning(r: Sandbox, signal: AbortSignal) {
        await this.poll(signal,async () => {
            const data = await json(await this.gateway.call(signal,'GET',path(r),[200],headers(r)));
            check(['Pending','Starting','Creating','Provisioning','Running'].includes(data?.state));
            return data.state === 'Running';
        });
    }

    async checkout(r: Sandbox, signal: AbortSignal) {
        // The image limits its clone to 840 seconds inside the 900-second read grant.
        await this.poll(signal,async () =>
            (await this.gateway.call(signal,'POST',path(r)+'/checkout',[204,202],headers(r))).status === 204,870);
    }

    async start(r: Sandbox, verifier: string, signal: AbortSignal): Promise<Assignment> {
        const {id, profile} = r;
        check(/^[a-f0-9]{64}$/.test(verifier));
        await this.gateway.call(signal,'POST',path(r)+'/start',[202],{...headers(r),'X-Host-Verifier':verifier});
        let destination: Assignment | undefined;
        await this.poll(signal,async () => {
            const opened = await this.gateway.call(signal,'POST',path(r)+'/activate',[200,409],headers(r));
            if (opened.status === 409) return false;
            const ports = (await json(opened))?.ports;
            check(Array.isArray(ports));
            destination = assignment(id,ports,{tenantId:profile.tenant,objectId:profile.owner},route(profile),profile.region);
            check(profile.network === 'private' || destination.host === id+'--8080.'+profile.region+'.adcproxy.io');
            return true;
        });
        return destination!;
    }
}

/** Compose trusted Azure adapters around one pinned APIM session. */
export function azureManagedProviders(target: ManagedTarget, getToken: GatewayToken):
    ManagedProviders<ManagedTarget, ManagedProfile, Assignment> {
    const gateway = new ApimGateway(target, getToken);
    return {gateway, sandbox:new AcaSandboxes(gateway), credentials:new CredentialManager(gateway, '/git'),
        inferenceCredentials: profile => gateway.inferenceCredentials(profile),
        egress:new AcaEgress(gateway)};
}

export class ManagedClient extends ManagedProvisioner<ManagedTarget, ManagedProfile, Assignment> {
    private readonly gateway: ProvisioningGateway<ManagedTarget, ManagedProfile>;

    constructor(target: ManagedTarget, getToken: GatewayToken) {
        const providers = azureManagedProviders(target, getToken);
        super(providers);
        this.gateway = providers.gateway;
    }

    /** Verify delegated inference without enrolling, granting access or sending model traffic.
     * Allow at most three 30s GET attempts total across profile verification and token exchange. */
    async checkInference(record: ManagedRecovery, signal: AbortSignal): Promise<void> {
        check(uuid(record.id) && record.profile.foundry && 'applicationId' in record.profile.foundry);
        let retry = true;
        async function read<T>(request: (attempt: AbortSignal) => Promise<T>): Promise<T> {
            signal.throwIfAborted();
            const attempt = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
            // Credential providers such as VS Code's getSession do not take a cancellation token.
            // A late credential cannot reach fetch because call() checks the attempt again.
            let cancel!: () => void;
            const cancelled = new Promise<never>((_, reject) => {
                cancel = () => reject(Error('Managed inference check cancelled.'));
                attempt.addEventListener('abort', cancel, {once:true});
            });
            try {
                const value = await Promise.race([request(attempt), cancelled]);
                attempt.throwIfAborted();
                return value;
            } catch (error) {
                signal.throwIfAborted();
                if (!retry || !(attempt.aborted || error instanceof GatewayUnavailable ||
                    (error instanceof FoundryConnectionError && error.status === 502))) throw error;
                retry = false;
                return read(request);
            } finally { attempt.removeEventListener('abort', cancel); }
        }
        const approved = await read(attempt => this.gateway.verify(record, attempt));
        const credentials = this.inferenceCredentials(approved);
        check(credentials && await read(attempt => credentials.status(attempt)));
    }
}
