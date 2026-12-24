import { SandboxGroupClient, endpointForRegion, type CreateDiskImageContent } from '@azure/containerapps-sandbox';
import type { TokenCredential } from '@azure/core-auth';
import { type Group, legacyRegion, validateRegion, validateGroup } from './policy.js';
import { type Provisioner, workspace } from './workspace.js';
import { validAcr, validIdentity } from './environment.js';
import { check } from './validation.js';

export { DATA_PLANE_SCOPE } from '@azure/containerapps-sandbox';
export { resolveMachine } from './manifest.js';
export { validatePlan } from './policy.js';
export { loadProject, ProjectError, type Project } from './project.js';
export type { AzureReposToken, Checkout, GitSource } from './git.js';
export { loadProfile, type Profile } from './profile.js';
export { baseImage, defaultDisk, runtimeConfig, workloadIdentities, validateEnvironment, repositoryUrl } from './environment.js';
export type { DevContainer, Environment, DiskImage, GitAuthor, Model, Feed, Repository } from './environment.js';
export type { Assignment, Developer, Foundry, Group, Route } from './policy.js';
export type { Ownership, Plan, Provisioner } from './workspace.js';

/** Accept a region from the previously verified ARM resource. Never follow a project-supplied endpoint. */
export function groupRegion(location: string, managementEndpoint?: string): string {
    validateRegion(location);
    if (managementEndpoint !== undefined) {
        const expected = endpointForRegion(location);
        check(managementEndpoint === expected || managementEndpoint === expected + '/');
    }
    return location;
}

/** Bind management to one existing group with the caller's explicit identity. */
function groupClient(credential: TokenCredential, group: Group) {
    validateGroup(group);
    const { subscriptionId, resourceGroup, sandboxGroup } = group;
    const client = new SandboxGroupClient(credential, endpointForRegion(group.region ?? legacyRegion),
        subscriptionId, resourceGroup, sandboxGroup, {
            retryOptions: { maxRetries: 0 }
        });
    // Requests include credentials, uploaded files and internal endpoints.
    client.pipeline.removePolicy({ name: 'logPolicy' });
    client.pipeline.removePolicy({ name: 'redirectPolicy' });
    return client;
}

export function createProvisioner(credential: TokenCredential, group: Group): Provisioner {
    const client = groupClient(credential, group);
    const { subscriptionId, resourceGroup, sandboxGroup } = group;
    return workspace({ subscriptionId, resourceGroup, sandboxGroup, region: group.region, labelKey: group.labelKey }, client.sandboxes);
}

export interface AcrDisk {
    image: string;
    name: string;
    identityResourceId: string;
    vnetConnection?: string;
}

/** Operator operation. Import once, separately from the short-lived workspace lifecycle. */
export function acrDiskRequest(group: Group, disk: AcrDisk): CreateDiskImageContent {
    validateGroup(group);
    check(validAcr(disk.image) && validIdentity(disk.identityResourceId) &&
        disk.identityResourceId.split('/')[2].toLowerCase() === group.subscriptionId.toLowerCase() &&
        /^[a-z0-9][a-z0-9-]{0,62}$/.test(disk.name) &&
        (disk.vnetConnection === undefined || /^[a-z0-9][a-z0-9-]{0,62}$/i.test(disk.vnetConnection)));
    return {
        name: disk.name, customerVnetConnectionName: disk.vnetConnection,
        source: { kind: 'registry', imageUrl: disk.image,
            authentication: { identity: { type: 'UserAssigned', identityResourceId: disk.identityResourceId } } }
    };
}

export async function importAcrDisk(credential: TokenCredential, group: Group, disk: AcrDisk, signal?: AbortSignal) {
    const request = acrDiskRequest(group, disk);
    try {
        const image = await groupClient(credential,group).diskImages.create(request, { abortSignal: signal });
        return { id: image.id, state: image.status.state };
    } catch {
        throw Error('Disk import unconfirmed. Check the group inventory before retrying.');
    }
}
