import { isIPv4 } from 'node:net';
import type { SandboxPort } from '@azure/containerapps-sandbox';
import { check, guid } from './validation.js';

export interface Group {
    subscriptionId: string;
    resourceGroup: string;
    sandboxGroup: string;
    /** From the trusted group resource. Missing only on older East US 2 records. */
    region?: string;
    /** Use a stable label key across creation and recovery. Defaults to remote-ahp. */
    labelKey?: string;
}

export interface Developer {
    tenantId: string;
    objectId: string;
}

export type Route = { network: 'public'; vnetConnection?: string } | {
    network: 'private';
    domain: string;
    ip: string;
    vnetConnection?: string;
};

export interface Foundry {
    account: string;
    identityResourceId: string;
    privateIp?: string;
}

export type Assignment = { sandbox_id: string; host: string } &
    ({ network: 'public' } | { ip: string });

export const legacyRegion = 'eastus2';
export function validateRegion(region: string) {
    check(typeof region === 'string' && /^[a-z][a-z0-9]{1,62}$/.test(region));
}
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const privateIp = (ip: string) => isIPv4(ip) && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
const name = /^[a-z0-9][a-z0-9-]{0,62}$/i;

export function validateGroup(group: Group) {
    if (group.region !== undefined) validateRegion(group.region);
    check(guid.test(group.subscriptionId) && typeof group.resourceGroup === 'string' &&
        /^[a-z0-9_.-]{1,90}$/i.test(group.resourceGroup) && !group.resourceGroup.endsWith('.') &&
        typeof group.sandboxGroup === 'string' && name.test(group.sandboxGroup) &&
        (group.labelKey === undefined || /^[a-z][a-z0-9-]{0,62}$/.test(group.labelKey)));
}

export function validatePlan(group: Group, developer: Developer, route: Route, foundry?: Foundry) {
    validateGroup(group);
    check(route.vnetConnection === undefined || typeof route.vnetConnection === 'string' && name.test(route.vnetConnection));
    check(guid.test(developer.tenantId) && guid.test(developer.objectId));
    if (route.network === 'private') {
        check(route.domain.endsWith('.' + (group.region ?? legacyRegion) + '.azurecontainerapps.io') &&
            route.domain.split('.').every(part => dnsLabel.test(part)) &&
            privateIp(route.ip));
        if (foundry) check(foundry.privateIp && privateIp(foundry.privateIp));
    } else {
        check(route.network === 'public' && !('ip' in route) && !('domain' in route) &&
            foundry?.privateIp === undefined);
    }
    if (foundry) {
        const id = foundry.identityResourceId.split('/');
        check(typeof foundry.account === 'string' && /^[a-z][a-z0-9]{2,40}$/.test(foundry.account) &&
            id[2]?.toLowerCase() === group.subscriptionId.toLowerCase() &&
            /^\/subscriptions\/[^/]+\/resourceGroups\/[a-z0-9_.-]+\/providers\/Microsoft\.ManagedIdentity\/userAssignedIdentities\/[a-z0-9_-]+$/i.test(foundry.identityResourceId));
    }
}

export function assignment(id: string, ports: SandboxPort[], developer: Developer, route: Route, region = legacyRegion): Assignment {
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
