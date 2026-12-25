import type { AddPortRequest, CreateSandboxRequest, EgressPolicy } from '@azure/containerapps-sandbox';
import { resolveMachine } from './manifest.js';
import { feedPath, repositoryUrl, type DiskImage, type Environment } from './environment.js';
import { check, guid } from './validation.js';
export { check, guid };

import type { Developer, Route, Foundry } from './assignment.js';
export * from './assignment.js';
export const responsesPath = '/openai/v1/responses';

export function sandboxRequest(labels: Record<string, string>, route: Route, legacyDisk?: DiskImage, manifest?: unknown): CreateSandboxRequest {
    const { disk, resources, interval, vnet, labels: requested } = resolveMachine(manifest, legacyDisk);
    check(vnet === undefined || vnet === route.vnetConnection);
    check(Object.keys(labels).every(key => !Object.hasOwn(requested, key)));
    return {
        labels: { ...requested, ...labels }, ports: [],
        sourcesRef: { diskImage: { ...disk, isPublic: 'name' in disk } },
        resources,
        lifecycle: {
            autoSuspend: { enabled: true, interval, mode: 'Disk' },
            autoDelete: { enabled: true, deleteIntervalSeconds: 3600, trigger: 'AfterCreation' }
        },
        egressPolicy: { defaultAction: 'Deny' },
        customerVnetConnectionName: route.vnetConnection
    };
}

const devOps = '499b84ac-1321-427f-aa17-267ca6975798';
const managed = (identityResourceId: string, resource = devOps) => ({
    managedIdentityRef: { type: 'UserAssigned' as const, format: 'Bearer {value}', resource, identityResourceId }
});

export function runtimePolicy(foundry?: Foundry, env: Environment = {}, manifest?: unknown): EgressPolicy {
    const rules: NonNullable<EgressPolicy['rules']> = [];
    const authorize = (valueRef: ReturnType<typeof managed> | { secretRef: { secretId: string; secretKey: string; format: string } }) => ({
        type: 'Transform' as const, headers: [
            { name: 'api-key', operation: 'Remove' as const },
            { name: 'Authorization', operation: 'Set' as const, valueRef }
        ]
    });
    if (foundry) rules.push({
        name: 'foundry-responses',
        match: { scheme: 'https', methods: ['POST'], host: foundry.account + '.services.ai.azure.com', path: responsesPath },
        action: authorize(managed(foundry.identityResourceId, 'https://cognitiveservices.azure.com'))
    });
    const repo = env.git?.remote;
    if (repo) {
        const url = new URL(repositoryUrl(repo));
        const auth = authorize(repo.provider === 'azureRepos' ? managed(repo.identityResourceId) :
            { secretRef: { secretId: repo.secretId, secretKey: repo.secretKey, format: 'Basic {value}' } });
        for (const operation of ['info/refs', 'git-upload-pack', ...(repo.access === 'push' ? ['git-receive-pack'] : [])]) {
            rules.push({ name: 'repo-' + operation.replace('/', '-'), match: { scheme: 'https', host: url.hostname,
                methods: [operation === 'info/refs' ? 'GET' : 'POST'], path: url.pathname + '/' + operation }, action: auth });
        }
    }
    // Azure Repos is a one-time transfer over the management channel, with no sandbox network grant.
    if (env.checkout?.git.startsWith('https://github.com/')) {
        const path = new URL(env.checkout.git).pathname;
        for (const [method, operation] of [['GET','info/refs'],['POST','git-upload-pack']]) {
            rules.push({ name: 'repo-' + operation.replace('/', '-'), match: { scheme: 'https', host: 'github.com',
                methods: [method], path: path + '/' + operation }, action: { type: 'Allow' } });
        }
    }
    if (env.nuget?.public) rules.push({
        name: 'nuget-public', match: { scheme: 'https', host: 'api.nuget.org', methods: ['GET','HEAD'] },
        action: { type: 'Allow' }
    });
    const feed = env.nuget?.azureArtifacts;
    if (feed) {
        for (const ids of feed.projectId ? [false,true] : [false]) {
            rules.push({ name: ids ? 'artifacts-ids' : 'artifacts-feed',
                match: { scheme: 'https', host: 'pkgs.dev.azure.com', methods: ['GET','HEAD'], path: feedPath(feed, ids) + '*' },
                action: authorize(managed(feed.identityResourceId)) });
        }
        for (const [i,host] of (feed.downloadHosts ?? []).entries()) {
            rules.push({ name: 'artifacts-download-' + i, match: { scheme: 'https', host, methods: ['GET','HEAD'] },
                action: { type: 'Transform', headers: [ { name: 'Authorization', operation: 'Remove' },
                    { name: 'Cookie', operation: 'Remove' } ] } });
        }
    }
    const extra = resolveMachine(manifest).rules;
    for (const rule of extra) check(!rules.some(current => current.match.host === rule.match.host));
    rules.push(...extra);
    return rules.length ? { defaultAction: 'Deny', trafficInspection: 'Full', rules } : { defaultAction: 'Deny' };
}

export function portRequest(developer: Developer): AddPortRequest {
    return { port: 8080, protocol: 'Http', auth: {
        anonymous: false,
        entraId: { enabled: true, tenantIds: [developer.tenantId], objectIds: [developer.objectId] }
    } };
}

// The service can return the HTTP policy nested or at the top level.
export function verifyRuntimePolicy(policy: EgressPolicy, foundry?: Foundry, env: Environment = {}, manifest?: unknown) {
    const http = policy.http ?? policy;
    check(http.defaultAction === 'Deny' && !http.hostRules?.length && !policy.http?.defaultForward &&
        (http.enforcementMode ?? 'Enforced') === 'Enforced' && (http.trafficInspection ?? 'Full') === 'Full');
    const expected = runtimePolicy(foundry, env, manifest).rules ?? [];
    const actual = http.rules ?? [];
    check(actual.length === expected.length);
    for (const [i, rule] of actual.entries()) {
        const { match, action } = rule;
        const want = expected[i];
        check(!rule.hookRef && !rule.proxyActions?.length && match.normalizePath !== false &&
            match.host === want.match.host && match.scheme === 'https' && match.path === want.match.path &&
            match.methods?.slice().sort().join(',') === want.match.methods!.slice().sort().join(','));
        check(action && action.type === want.action!.type && !action.host && !action.path && !action.scheme &&
            !action.forwardProxy && !action.forward && (action.headers?.length ?? 0) === (want.action!.headers?.length ?? 0));
        for (const [j, header] of (action.headers ?? []).entries()) {
            const target = want.action!.headers![j];
            const ref = header.valueRef, wanted = target.valueRef;
            check(header.name.toLowerCase() === target.name.toLowerCase() && header.operation === target.operation &&
                !header.value && !!ref === !!wanted);
            if (wanted?.managedIdentityRef) {
                const mi = ref?.managedIdentityRef;
                check(!ref?.secretRef && mi?.type === 'UserAssigned' && mi.format === 'Bearer {value}' &&
                    mi.resource === wanted.managedIdentityRef.resource && mi.identityResourceId?.toLowerCase() ===
                    wanted.managedIdentityRef.identityResourceId!.toLowerCase());
            } else if (wanted?.secretRef) {
                check(!ref?.managedIdentityRef && ref?.secretRef?.secretId === wanted.secretRef.secretId &&
                    ref.secretRef.secretKey === wanted.secretRef.secretKey && ref.secretRef.format === 'Basic {value}');
            }
        }
    }
}
