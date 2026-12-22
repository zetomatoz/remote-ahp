import { SandboxGroupClient, endpointForRegion } from '@azure/containerapps-sandbox';
import type { TokenCredential } from '@azure/core-auth';
import { type Group, region, validateGroup } from './policy.js';
import { type Provisioner, workspace } from './workspace.js';

export { DATA_PLANE_SCOPE } from '@azure/containerapps-sandbox';
export { validatePlan } from './policy.js';
export type { Assignment, Developer, Foundry, Group, Route } from './policy.js';
export type { Ownership, Plan, Provisioner } from './workspace.js';

/** Bind operations to one existing East US 2 group with the caller's explicit management identity. */
export function createProvisioner(credential: TokenCredential, group: Group): Provisioner {
    validateGroup(group);
    const { subscriptionId, resourceGroup, sandboxGroup } = group;
    const client = new SandboxGroupClient(credential, endpointForRegion(region),
        subscriptionId, resourceGroup, sandboxGroup, {
            retryOptions: { maxRetries: 0 }
        });
    // Requests include credentials, uploaded files and internal endpoints.
    client.pipeline.removePolicy({ name: 'logPolicy' });
    client.pipeline.removePolicy({ name: 'redirectPolicy' });
    return workspace({ subscriptionId, resourceGroup, sandboxGroup, labelKey: group.labelKey }, client.sandboxes);
}
