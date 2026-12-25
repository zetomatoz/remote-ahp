// Operator-managed ACA. No Azure management credential, Git transport, SDK or editor dependency.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { assignment, validatePlan, type Assignment, type Route } from './assignment.js';
import { check, fields, guid } from './validation.js';

export type EnterpriseTarget = Readonly<{ endpoint: string; apiId: string }>;
export type EnterpriseProfile = Readonly<{
    tenant: string; owner: string; region: string; group: string; disk: string; repository: string;
    network: 'public' | 'private'; ip?: string; domain?: string;
    hours: number; cpu: number; memoryGiB: number;
}>;
export interface EnterpriseRecovery {
    target: EnterpriseTarget;
    profile: EnterpriseProfile;
    requestId: string;
    id?: string;
}
interface Hooks {
    signal: AbortSignal;
    report(phase: string): void;
    checkpoint(recovery: EnterpriseRecovery): Promise<void>;
    saveKey(destination: Assignment, key: string): Promise<void>;
    rolledBack(): Promise<void>;
}

const uuid = (value: unknown): value is string => typeof value === 'string' && guid.test(value);
const resource = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/([a-z0-9_.-]+)\/providers\/Microsoft\.App\/sandboxGroups\/([a-z0-9-]+)$/i;
const repo = /^https:\/\/dev\.azure\.com\/[a-zA-Z0-9][\w.-]{0,63}\/[a-zA-Z0-9][\w.-]{0,127}\/_git\/[a-zA-Z0-9][\w.-]{0,127}$/;
const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function enterpriseTarget(endpoint: string, apiId: string): EnterpriseTarget {
    try {
        const url = new URL(endpoint);
        check(typeof endpoint === 'string' && url.protocol === 'https:' && !url.port && host.test(url.hostname) &&
            url.hostname.length <= 253 && endpoint === url.origin + '/enterprise' && uuid(apiId));
        return Object.freeze({endpoint, apiId: apiId.toLowerCase()});
    } catch {
        throw Error('Use a trusted HTTPS gateway ending in /enterprise and its application ID.');
    }
}

function route(p: EnterpriseProfile): Route {
    return p.network === 'public' ? {network:'public'} : {network:'private', ip:p.ip!, domain:p.domain!};
}
function validate(p: EnterpriseProfile) {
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
    } catch { throw Error('Invalid enterprise gateway response.'); }
    finally { await reader.cancel().catch(() => {}); }
}

export class EnterpriseClient {
    private readonly target: EnterpriseTarget;
    private readonly token: (signal: AbortSignal) => Promise<string>;
    private pinned?: EnterpriseProfile;
    constructor(target: EnterpriseTarget, getToken: (signal: AbortSignal) => Promise<string>) {
        this.target = enterpriseTarget(target.endpoint,target.apiId);
        this.token = getToken;
    }

    private async call(signal: AbortSignal, method: string, path: string, allowed: number[],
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
            throw Error('Enterprise gateway unavailable. Check the endpoint and network.');
        }
        if (!allowed.includes(response.status)) {
            await response.body?.cancel().catch(() => {});
            if ([401,403].includes(response.status)) throw Error('Enterprise access denied. Check your account and permissions.');
            throw Error('Enterprise operation failed (HTTP ' + response.status + ').');
        }
        return response;
    }

    async profile(signal: AbortSignal): Promise<EnterpriseProfile> {
        const p = validate(await json(await this.call(signal,'GET','/profile',[200])));
        check(!this.pinned || isDeepStrictEqual(this.pinned,p));
        return this.pinned = p;
    }

    async gitStatus(signal: AbortSignal): Promise<boolean> {
        const result = await json(await this.call(signal,'GET','/git',[200]));
        check(typeof result?.connected === 'boolean');
        return result.connected;
    }

    async login(signal: AbortSignal): Promise<string> {
        const data = await json(await this.call(signal,'POST','/git/login',[200]));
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
        await this.call(signal,'POST','/git/confirm',[204],{'X-Consent-Code':code});
    }

    private async verify(r: EnterpriseRecovery, signal: AbortSignal) {
        check(isDeepStrictEqual(r.target,this.target) && uuid(r.requestId) && (r.id === undefined || uuid(r.id)));
        check(isDeepStrictEqual(validate(r.profile),await this.profile(signal)));
    }

    async grant(r: EnterpriseRecovery, mode: 'read'|'write'|'close', signal: AbortSignal): Promise<void> {
        check(['read','write','close'].includes(mode) && uuid(r.id));
        await this.verify(r,signal);
        if (mode !== 'close' && !await this.gitStatus(signal)) throw Error('Connect the original enterprise Git account.');
        await this.call(signal,'POST','/sandboxes/'+r.id+'/git/'+mode,[204],{'X-Workspace-Request':r.requestId});
    }

    private async poll(signal: AbortSignal, ready: () => Promise<boolean>, seconds = 300) {
        const deadline = performance.now() + seconds * 1000;
        while (performance.now() < deadline) {
            if (await ready()) return;
            await pause(2500,undefined,{signal});
        }
        throw Error('Timed out waiting for the enterprise sandbox.');
    }

    async remove(r: EnterpriseRecovery, signal: AbortSignal): Promise<void> {
        await this.verify(r,signal);
        let id = r.id;
        if (!id) {
            // A response may have been lost after ACA accepted create. Never replay a billable request.
            const result = await json(await this.call(signal,'GET','/requests/'+r.requestId,[200]));
            check(uuid(result?.id));
            id = result.id;
        }
        const headers = {'X-Workspace-Request':r.requestId};
        const path = '/sandboxes/'+id;
        const response = await this.call(signal,'DELETE',path,[204,410],headers);
        if (response.status === 204) await this.poll(signal,async () =>
            (await this.call(signal,'GET',path,[200,410],headers)).status === 410);
    }

    async provision(profile: EnterpriseProfile, hooks: Hooks): Promise<void> {
        const {signal,report} = hooks;
        const requestId = randomUUID();
        profile = validate(profile);
        let recovery: EnterpriseRecovery = {target:this.target, profile, requestId};
        await this.verify(recovery,signal);
        if (!await this.gitStatus(signal)) throw Error('Connect the original enterprise Git account.');
        const headers = {'X-Workspace-Request':requestId};
        await hooks.checkpoint({...recovery});
        try {
            report('creating the approved enterprise sandbox');
            const created = await json(await this.call(signal,'POST','/sandboxes',[201],headers));
            check(uuid(created?.id));
            const id = created.id as string;
            recovery = {...recovery,id};
            await hooks.checkpoint({...recovery});
            const path = '/sandboxes/'+id;
            await this.poll(signal,async () => {
                const data = await json(await this.call(signal,'GET',path,[200],headers));
                check(['Pending','Starting','Creating','Provisioning','Running'].includes(data?.state));
                return data.state === 'Running';
            });
            report('checking out the approved repository in the sandbox');
            await this.call(signal,'POST',path+'/git/read',[204],headers);
            // The image limits its clone to 840 seconds inside the 900-second read grant.
            await this.poll(signal,async () => (await this.call(signal,'POST',path+'/checkout',[204,202],headers)).status === 204, 870);
            await this.call(signal,'POST',path+'/git/close',[204],headers);
            report('starting Agent Host with Git access closed');
            const key = randomBytes(32).toString('hex');
            const verifier = createHash('sha256').update(key).digest('hex');
            await this.call(signal,'POST',path+'/start',[202],{...headers,'X-Host-Verifier':verifier});
            let destination: Assignment | undefined;
            await this.poll(signal,async () => {
                const opened = await this.call(signal,'POST',path+'/activate',[200,409],headers);
                if (opened.status === 409) return false;
                const ports = (await json(opened))?.ports;
                check(Array.isArray(ports));
                destination = assignment(id,ports,{tenantId:profile.tenant,objectId:profile.owner},route(profile),profile.region);
                check(profile.network === 'private' || destination.host === id+'--8080.'+profile.region+'.adcproxy.io');
                return true;
            });
            signal.throwIfAborted();
            await hooks.saveKey(destination!,key);
            signal.throwIfAborted();
        } catch (error) {
            // Cleanup has an independent deadline. Keep the journal if deletion cannot be proved.
            const cleanup = AbortSignal.timeout(60000);
            if (recovery.id) await this.grant(recovery,'close',cleanup).catch(() => {});
            try { await this.remove(recovery,cleanup); await hooks.rolledBack(); }
            catch { throw Error('Enterprise setup interrupted. Use Sandboxes to reconcile and remove this workspace.'); }
            throw error;
        }
    }
}
