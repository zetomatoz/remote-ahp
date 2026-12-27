// Operator-managed ACA. No Azure management credential, Git transport, SDK or editor dependency.
import { ManagedProvisioner, type ManagedProviders, type Active, type Recovery,
    type CredentialProvider, type GitAccess, type EgressProvider, type SandboxProvider,
    type ProvisioningGateway } from '@remote-ahp/sandboxes';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { assignment, validatePlan, type Assignment, type Route } from './assignment.js';
import { check, fields, guid } from './validation.js';

export type ManagedTarget = Readonly<{ endpoint: string; apiId: string }>;
export type ManagedProfile = Readonly<{
    tenant: string; owner: string; region: string; group: string; disk: string; repository: string;
    network: 'public' | 'private'; ip?: string; domain?: string;
    hours: number; cpu: number; memoryGiB: number;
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
    fields(p, ['tenant','owner','region','group','disk','repository','network','ip','domain','hours','cpu','memoryGiB']);
    const match = typeof p.group === 'string' && resource.exec(p.group);
    check(match && uuid(p.tenant) && uuid(p.owner) && uuid(p.disk) && typeof p.region === 'string' &&
        typeof p.repository === 'string' && repo.test(p.repository) && !p.repository.includes('..') &&
        [p.hours,p.cpu,p.memoryGiB].every(x => Number.isSafeInteger(x) && x > 0 && x <= 1024));
    check(p.network === 'public' ? !('ip' in p) && !('domain' in p) :
        p.network === 'private' && typeof p.domain === 'string' && typeof p.ip === 'string');
    validatePlan({subscriptionId:match[1],resourceGroup:match[2],sandboxGroup:match[3],region:p.region},
        {tenantId:p.tenant,objectId:p.owner},route(p));
    return Object.freeze({...p});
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
            throw Error('Managed gateway unavailable. Check the endpoint and network.');
        }
        if (!allowed.includes(response.status)) {
            await response.body?.cancel().catch(() => {});
            if ([401,403].includes(response.status)) throw Error('Managed access denied. Check your account and permissions.');
            throw Error('Managed operation failed (HTTP ' + response.status + ').');
        }
        return response;
    }

    async profile(signal: AbortSignal): Promise<ManagedProfile> {
        const p = validate(await json(await this.call(signal,'GET','/profile',[200])));
        check(!this.pinned || isDeepStrictEqual(this.pinned,p));
        return this.pinned = p;
    }

    async verify(r: ManagedRecovery, signal: AbortSignal): Promise<ManagedProfile> {
        check(isDeepStrictEqual(r.target,this.target) && uuid(r.requestId) && (r.id === undefined || uuid(r.id)));
        const approved = validate(r.profile);
        check(isDeepStrictEqual(approved,await this.profile(signal)));
        return approved;
    }
}

class CredentialManager implements CredentialProvider {
    constructor(private readonly gateway: ApimGateway) {}

    async status(signal: AbortSignal): Promise<boolean> {
        const result = await json(await this.gateway.call(signal,'GET','/git',[200]));
        check(typeof result?.connected === 'boolean');
        return result.connected;
    }

    async login(signal: AbortSignal): Promise<string> {
        const data = await json(await this.gateway.call(signal,'POST','/git/login',[200]));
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
        await this.gateway.call(signal,'POST','/git/confirm',[204],{'X-Consent-Code':code});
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
        const created = await json(await this.gateway.call(signal,'POST','/sandboxes',[201],headers(r)));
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
    return {gateway, sandbox:new AcaSandboxes(gateway), credentials:new CredentialManager(gateway),
        egress:new AcaEgress(gateway)};
}

export class ManagedClient extends ManagedProvisioner<ManagedTarget, ManagedProfile, Assignment> {
    constructor(target: ManagedTarget, getToken: GatewayToken) {
        super(azureManagedProviders(target, getToken));
    }
}
