import { isIPv4 } from 'node:net';
import type { AddPortRequest, CreateSandboxRequest, EgressPolicy, SandboxPort } from '@azure/containerapps-sandbox';

export interface Group {
    subscriptionId: string;
    resourceGroup: string;
    sandboxGroup: string;
    /** Use a stable label key across creation and recovery. Defaults to remote-ahp. */
    labelKey?: string;
}

export interface Developer {
    tenantId: string;
    objectId: string;
}

export type Route = { network: 'public' } | {
    network: 'private';
    domain: string;
    ip: string;
    vnetConnection: string;
};

export interface Foundry {
    account: string;
    identityResourceId: string;
    privateIp?: string;
}

export type Assignment = { sandbox_id: string; host: string } &
    ({ network: 'public' } | { ip: string });

export const region = 'eastus2';
export const responsesPath = '/openai/v1/responses';
export const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const privateIp = (ip: string) => isIPv4(ip) && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
const name = /^[a-z0-9][a-z0-9-]{0,62}$/i;

export function check(condition: unknown): asserts condition {
    if (!condition) throw Error('Unexpected provisioning configuration or response.');
}

export function validateGroup(group: Group) {
    check(guid.test(group.subscriptionId) && typeof group.resourceGroup === 'string' &&
        /^[a-z0-9_.-]{1,90}$/i.test(group.resourceGroup) && !group.resourceGroup.endsWith('.') &&
        typeof group.sandboxGroup === 'string' && name.test(group.sandboxGroup) &&
        (group.labelKey === undefined || /^[a-z][a-z0-9-]{0,62}$/.test(group.labelKey)));
}

export function validatePlan(group: Group, developer: Developer, route: Route, foundry?: Foundry) {
    check(guid.test(developer.tenantId) && guid.test(developer.objectId));
    if (route.network === 'private') {
        check(route.domain.endsWith('.eastus2.azurecontainerapps.io') &&
            route.domain.split('.').every(part => dnsLabel.test(part)) &&
            privateIp(route.ip) && typeof route.vnetConnection === 'string' && name.test(route.vnetConnection));
        if (foundry) check(foundry.privateIp && privateIp(foundry.privateIp));
    } else {
        check(route.network === 'public' && !('ip' in route) && !('domain' in route) &&
            !('vnetConnection' in route) && foundry?.privateIp === undefined);
    }
    if (foundry) {
        const id = foundry.identityResourceId.split('/');
        check(typeof foundry.account === 'string' && /^[a-z][a-z0-9]{2,40}$/.test(foundry.account) &&
            id[2]?.toLowerCase() === group.subscriptionId.toLowerCase() &&
            /^\/subscriptions\/[^/]+\/resourceGroups\/[a-z0-9_.-]+\/providers\/Microsoft\.ManagedIdentity\/userAssignedIdentities\/[a-z0-9_-]+$/i.test(foundry.identityResourceId));
    }
}

export function sandboxRequest(labels: Record<string, string>, route: Route): CreateSandboxRequest {
    return {
        labels, ports: [],
        sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } },
        resources: { cpu: '2000m', memory: '4096Mi' },
        lifecycle: {
            autoSuspend: { enabled: true, interval: 900, mode: 'Disk' },
            autoDelete: { enabled: true, deleteIntervalSeconds: 3600, trigger: 'AfterCreation' }
        },
        egressPolicy: { defaultAction: 'Deny' },
        customerVnetConnectionName: route.network === 'private' ? route.vnetConnection : undefined
    };
}

export function runtimePolicy(foundry?: Foundry): EgressPolicy {
    if (!foundry) return { defaultAction: 'Deny' };
    return {
        defaultAction: 'Deny', trafficInspection: 'Full',
        rules: [{
            name: 'foundry-responses',
            match: { scheme: 'https', methods: ['POST'], host: foundry.account + '.services.ai.azure.com', path: responsesPath },
            action: { type: 'Transform', headers: [
                { name: 'api-key', operation: 'Remove' },
                { name: 'Authorization', operation: 'Set', valueRef: { managedIdentityRef: {
                    type: 'UserAssigned', format: 'Bearer {value}', resource: 'https://cognitiveservices.azure.com',
                    identityResourceId: foundry.identityResourceId
                } } }
            ] }
        }]
    };
}

export function portRequest(developer: Developer): AddPortRequest {
    return { port: 8080, protocol: 'Http', auth: {
        anonymous: false,
        entraId: { enabled: true, tenantIds: [developer.tenantId], objectIds: [developer.objectId] }
    } };
}

// The service can return the HTTP policy nested or at the top level.
export function verifyRuntimePolicy(policy: EgressPolicy, foundry?: Foundry) {
    const http = policy.http ?? policy;
    check(http.defaultAction === 'Deny' && !http.hostRules?.length &&
        (http.enforcementMode ?? 'Enforced') === 'Enforced' && (http.trafficInspection ?? 'Full') === 'Full');
    if (!foundry) return check(!http.rules?.length);
    check(http.rules?.length === 1);
    const { match, action, hookRef } = http.rules[0];
    check(!hookRef && match.host === foundry.account + '.services.ai.azure.com' &&
        match.scheme === 'https' && match.path === responsesPath &&
        match.methods?.length === 1 && match.methods[0] === 'POST');
    check(action?.type === 'Transform' && !action.host && !action.forwardProxy && action.headers?.length === 2);
    const [remove, set] = action.headers;
    const ref = set.valueRef?.managedIdentityRef;
    check(remove.name.toLowerCase() === 'api-key' && remove.operation === 'Remove' &&
        set.name.toLowerCase() === 'authorization' && set.operation === 'Set' &&
        ref?.type === 'UserAssigned' && ref.resource === 'https://cognitiveservices.azure.com' &&
        ref.identityResourceId?.toLowerCase() === foundry.identityResourceId.toLowerCase() && ref.format === 'Bearer {value}');
}

export function assignment(id: string, ports: SandboxPort[], developer: Developer, route: Route): Assignment {
    check(ports.length === 1);
    const { auth, url, port, protocol } = ports[0];
    const entra = auth?.entraId;
    check(port === 8080 && (protocol === undefined || protocol === 'Http') &&
        auth?.anonymous === false && !auth.github?.enabled && entra?.enabled === true &&
        entra.tenantIds?.length === 1 && entra.tenantIds[0] === developer.tenantId &&
        entra.objectIds?.length === 1 && entra.objectIds[0] === developer.objectId &&
        !entra.emails?.length && !entra.emailSuffixes?.length);
    const host = /^https:\/\/([a-z0-9.-]+)(?::443)?\/?$/.exec(url)?.[1];
    const suffix = route.network === 'private' ? route.domain : region + '.adcproxy.io';
    check(host && host.length <= 253 && host.endsWith('.' + suffix) && dnsLabel.test(host.slice(0, -suffix.length - 1)));
    return route.network === 'private' ? { sandbox_id: id, host, ip: route.ip } :
        { sandbox_id: id, host, network: 'public' };
}
