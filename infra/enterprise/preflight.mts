// Operator only. Read ARM, Graph and ACA through Azure CLI, never access an Azure Repos
// repository or read a Key Vault secret. Fail closed on limits or ambiguous replies.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const name = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const groupName = /^[a-z0-9_.-]{1,90}$/i;
const repository =
    /^https:\/\/dev\.azure\.com\/[A-Za-z0-9][\w.-]{0,63}\/[A-Za-z0-9][\w.-]{0,127}\/_git\/[A-Za-z0-9][\w.-]{0,127}$/;
const cli = '04b07795-8ddb-461a-bbee-02f9e1bf7b46';
const azureDevOps = '499b84ac-1321-427f-aa17-267ca6975798';
const cognitive = '7d312290-28c8-473c-a0ed-8e53749b6d6d';
const impersonation = '5f1e8914-a52b-429f-9324-91b92b81adaf';
const secretUri = /^https:\/\/([a-z][a-z0-9-]{1,22}[a-z0-9])\.vault\.azure\.net\/secrets\/[a-zA-Z0-9-]{1,127}$/;
const openAIUser = '/providers/microsoft.authorization/roledefinitions/5e0bd9bd-7b93-4f28-af87-19fc36ad61bd';
const identityName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,127}$/;
const apimVersion = '?api-version=2024-05-01';
const acaVersion = '?api-version=2026-09-01-preview';
const arm = 'https://management.azure.com/';
const graph = 'https://graph.microsoft.com/';
const aca = 'https://management.azuredevcompute.io';

class PreflightError extends Error {}
function check(value: unknown, reason: string): asserts value {
    if (!value) throw new PreflightError(reason);
}

function secretReference(input: any, field: string) {
    const reference = input?.reference;
    const vault = reference?.keyVault?.id;
    check(
        reference &&
            Object.keys(input).length === 1 &&
            typeof vault === 'string' &&
            /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[a-z0-9_.-]{1,90}\/providers\/Microsoft\.KeyVault\/vaults\/[a-z0-9-]{3,24}$/i.test(
                vault
            ) &&
            guid.test(vault.split('/')[2]) &&
            !vault.split('/')[4].endsWith('.') &&
            typeof reference.secretName === 'string' && /^[a-zA-Z0-9-]{1,127}$/.test(reference.secretName),
        'Supply only a Key Vault reference for ' + field + '.'
    );
    const uri = 'https://' + vault.split('/').at(-1) + '.vault.azure.net/secrets/' + reference.secretName;
    return { vault, uri: uri.toLowerCase() };
}

export function parameters(input: any) {
    const p = input?.parameters;
    check(p && typeof p === 'object', 'Use the deployment parameters file format in example.json.');
    const { vault, uri: gitUri } = secretReference(p.gitClientSecret, 'gitClientSecret');
    const options = new Set(['gitClientSecret']);
    function read(key: string, fallback?: string): string {
        options.add(key);
        const value = key in p ? p[key]?.value : fallback;
        check(typeof value === 'string' && value === value.trim(), 'Missing or invalid ' + key + '.');
        return value;
    }
    const apim = read('apimName'),
        group = read('sandboxGroupName'),
        proxy = read('webhookIdentityName', group + '-egress');
    check(
        /^[a-z][a-z0-9-]{0,48}[a-z0-9]$/.test(apim) &&
            name.test(group) &&
            identityName.test(proxy),
        'Check the APIM, sandbox group and webhook identity names.'
    );
    const repo = read('repositoryUrl');
    check(
        repository.test(repo) && !repo.includes('..'),
        'Use one exact HTTPS Azure Repos URL with simple path segments.'
    );
    const disk = read('diskImageId'),
        api = read('provisioningAppId'),
        hook = read('webhookAppId'),
        git = read('gitClientId'),
        editor = read('editorClientId', cli);
    check(
        [disk, api, hook, git, editor].every((value) => guid.test(value)) &&
            new Set([api, hook, git, cli]).size === 4 &&
            ![api, hook, git].includes(editor),
        'Use distinct lowercase GUIDs for the three applications and public clients.'
    );
    const domain = read('privateDomain', ''),
        ip = read('privateIp', ''),
        vnet = read('vnetConnection', '');
    check(!vnet || (name.test(vnet) && vnet !== 'none'), 'Check vnetConnection.');
    check(
        (!domain && !ip) ||
            (domain.length <= 253 &&
                domain.endsWith('.azurecontainerapps.io') &&
                domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
                isIPv4(ip) &&
                /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip)),
        'Specify both a private ingress domain and an approved private IPv4 address.'
    );
    const foundryAccount = read('foundryAccount', ''),
        foundryDeployment = read('foundryDeployment', ''),
        foundryResourceGroup = read('foundryResourceGroup', ''),
        foundryClientId = read('foundryClientId', ''),
        foundryApplicationId = read('foundryApplicationId', ''),
        foundrySecretId = read('foundrySecretId', '');
    const delegated = Boolean(foundryClientId || foundryApplicationId || foundrySecretId || 'foundryClientSecret' in p);
    let foundryVault: string | undefined;
    if (delegated) {
        options.add('foundryClientSecret');
        const client = secretReference(p.foundryClientSecret, 'foundryClientSecret');
        const host = secretUri.exec(foundrySecretId)?.[1];
        check(host && !host.includes('--') &&
            new Set([gitUri, client.uri, foundrySecretId.toLowerCase()]).size === 3,
            'Use a distinct versionless Foundry API secret URI in Azure Key Vault and separate OAuth client secrets.');
        foundryVault = client.vault;
        check(foundryClientId !== foundryApplicationId &&
            [foundryClientId, foundryApplicationId].every(id =>
                guid.test(id) && ![api, hook, git, editor, cli, cognitive, azureDevOps].includes(id)),
            'Use two dedicated, distinct lowercase application IDs for delegated Foundry inference.');
    }
    options.add('foundryIdentities');
    const identities = 'foundryIdentities' in p ? p.foundryIdentities?.value : {};
    check(identities && typeof identities === 'object' && !Array.isArray(identities),
        'Use an object mapping developer object IDs to dedicated Foundry identities.');
    const entries = Object.entries(identities);
    const names = new Set([proxy.toLowerCase()]);
    const owners = entries.map(([owner, name]) => {
        check(guid.test(owner) && typeof name === 'string' && identityName.test(name) && !names.has(name.toLowerCase()),
            'Use a lowercase Entra object ID and a distinct Foundry identity per developer, separate from the webhook identity.');
        names.add(name.toLowerCase());
        return { owner, name };
    });
    check(
        owners.length || delegated
            ? !(owners.length && delegated) && owners.length <= 8 &&
                /^[a-z][a-z0-9]{2,40}$/.test(foundryAccount) && foundryAccount !== 'none' &&
                /^\w[\w.-]{0,63}$/.test(foundryDeployment) && foundryDeployment !== 'none' &&
                (!foundryResourceGroup || (groupName.test(foundryResourceGroup) && !foundryResourceGroup.endsWith('.')))
            : !foundryAccount && !foundryDeployment && !foundryResourceGroup,
        'Supply a Foundry account and deployment with either delegated credentials or one to eight identity assignments.'
    );
    check(
        Object.keys(p).every((key) => options.has(key)),
        'Unexpected deployment parameter.'
    );
    return { apim, group, proxy, disk, api, hook, git, editor, domain, vault,
        foundryAccount, foundryDeployment, foundryResourceGroup, owners, delegated,
        foundryClientId, foundryApplicationId, foundryVault };
}

function az(...args: string[]) {
    try {
        return JSON.parse(
            execFileSync('az', [...args, '--only-show-errors', '-o', 'json'], {
                timeout: 30000,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore']
            })
        );
    } catch {
        throw new PreflightError('Azure CLI read failed. Check the account, permissions and resource names.');
    }
}

function verifyInference(
    p: ReturnType<typeof parameters>, rg: string, subscription: string, tenant: string,
    identityBase: string, proxyPrincipal: string, read: (url: string) => any
) {
    if (!p.foundryAccount) return;
    const ids = Object.fromEntries(p.owners.map(({ owner, name }) => [owner, identityBase + name]));
    check(Buffer.from(JSON.stringify(ids)).toString('base64').length <= 4096,
        'The encoded Foundry identity map exceeds the APIM named value limit. Shorten identity names.');
    const scope = '/subscriptions/' + subscription + '/resourceGroups/' + (p.foundryResourceGroup || rg) +
        '/providers/Microsoft.CognitiveServices/accounts/' + p.foundryAccount;
    const url = arm + scope.slice(1);
    const account = read(url + '?api-version=2025-06-01');
    check(account.kind === 'AIServices' && account.properties?.provisioningState === 'Succeeded' &&
        account.properties.customSubDomainName === p.foundryAccount,
        'Use a ready Foundry account whose custom subdomain matches foundryAccount.');
    const model = read(url + '/deployments/' + p.foundryDeployment + '?api-version=2025-06-01');
    check(model.name === p.foundryDeployment && model.properties?.provisioningState === 'Succeeded' &&
        model.properties.model?.format === 'OpenAI', 'Check the Foundry OpenAI deployment name and state.');
    // Delegated authorization is evaluated as each user. Their permissions and
    // consent are verified at runtime, never inferred from the webhook identity.
    if (p.delegated) return;
    const roles = read(url + '/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01&$filter=atScope()');
    check(!roles.nextLink && Array.isArray(roles.value), 'Check the complete Foundry role assignment inventory.');
    const principals = new Set([proxyPrincipal]);
    const foundryPrincipals: Record<string, string> = {};
    for (const [owner, identityId] of Object.entries(ids)) {
        const identity = read(arm + identityId.slice(1) + '?api-version=2023-01-31');
        const principal = identity.properties?.principalId?.toLowerCase();
        check(identity.properties?.tenantId?.toLowerCase() === tenant && guid.test(principal) && !principals.has(principal),
            'Check that each inference identity has a distinct principal in the gateway tenant.');
        principals.add(principal);
        check(roles.value.some(({ properties: role }: any) =>
            role?.scope?.toLowerCase() === scope.toLowerCase() && role.principalId?.toLowerCase() === principal &&
            !role.condition && [openAIUser, '/subscriptions/' + subscription + openAIUser].includes(role.roleDefinitionId?.toLowerCase())
        ), 'Grant Cognitive Services OpenAI User directly on the selected Foundry account to each inference identity.');
        foundryPrincipals[owner] = principal;
    }
    return foundryPrincipals;
}

// A populated APIM gateway can return a continuation even for a single authorization provider.
// Send an ARM token only to the original collection, never to an arbitrary continuation URL.
function providerNames(endpoint: string, read: (url: string) => any) {
    const names = new Set<string>();
    const seen = new Set<string>();
    const reason = 'Inspect gateway Credential Manager inventory before deployment.';
    const collection = new URL(endpoint + apimVersion);
    let url = collection.href;
    for (;;) {
        const page = read(url);
        check(Array.isArray(page.value), reason);
        for (const item of page.value) {
            check(typeof item.name === 'string' && !names.has(item.name.toLowerCase()), reason);
            names.add(item.name.toLowerCase());
        }
        if (!page.nextLink) return names;
        check(typeof page.nextLink === 'string' && page.nextLink.length <= 16384 && seen.size < 19, reason);
        const next = new URL(page.nextLink);
        const cursor = [...next.searchParams].find(([key]) => /^\$?skiptoken$/i.test(key))?.[1];
        check(next.origin === collection.origin && !next.username && !next.password && !next.hash &&
            next.pathname.toLowerCase() === collection.pathname.toLowerCase() &&
            next.searchParams.size === 2 && next.searchParams.get('api-version') === collection.searchParams.get('api-version') &&
            cursor && !seen.has(cursor), reason);
        seen.add(cursor);
        url = endpoint + next.search;
    }
}

function verifyDelegation(
    p: ReturnType<typeof parameters>, redirect: string, application: (id: string) => any,
    read: (url: string, resource: string) => any
) {
    const client = application(p.foundryClientId);
    const middle = application(p.foundryApplicationId);
    const onlyScope = (app: any, resource: string, permission: string) => {
        const permissions = app.requiredResourceAccess;
        if (permissions?.length !== 1 || permissions[0].resourceAppId !== resource) return false;
        const access = permissions[0].resourceAccess;
        return access?.length === 1 && access[0].type === 'Scope' && access[0].id === permission;
    };
    check(client.appId === p.foundryClientId && middle.appId === p.foundryApplicationId &&
        [client, middle].every(app => app.signInAudience === 'AzureADMyOrg' &&
            !app.isFallbackPublicClient && !app.publicClient?.redirectUris?.length && !app.spa?.redirectUris?.length),
        'Use dedicated confidential, single-tenant Foundry applications.');
    const scopes = middle.api?.oauth2PermissionScopes;
    check(middle.identifierUris?.length === 1 && middle.identifierUris[0] === 'api://' + p.foundryApplicationId &&
        middle.api?.requestedAccessTokenVersion === 1 && scopes?.length === 1 &&
        scopes[0].value === 'Inference.Use' && scopes[0].isEnabled && guid.test(scopes[0].id) &&
        onlyScope(middle, cognitive, impersonation),
        'The Foundry API must issue v1 tokens for Inference.Use and request delegated Cognitive Services user_impersonation only.');
    check(client.web?.redirectUris?.length === 1 && client.web.redirectUris[0] === redirect &&
        onlyScope(client, p.foundryApplicationId, scopes[0].id),
        'Point the Foundry OAuth client at the Credential Manager redirect with only delegated Inference.Use.');
    for (const id of [p.foundryClientId, p.foundryApplicationId, cognitive]) {
        const fields = id === cognitive ? 'appId,accountEnabled,oauth2PermissionScopes' : 'appId,accountEnabled';
        const principal = read(graph + "v1.0/servicePrincipals(appId='" + id + "')?$select=" + fields, graph);
        check(principal.appId === id && principal.accountEnabled === true &&
            (id !== cognitive || principal.oauth2PermissionScopes?.some((s: any) =>
                s.id === impersonation && s.isEnabled && s.value === 'user_impersonation')),
            'Verify both Foundry enterprise applications and delegated Cognitive Services in the selected tenant.');
    }
}

export function preflight(rg: string, p: ReturnType<typeof parameters>, run = az) {
    check(groupName.test(rg) && !rg.endsWith('.'), 'Check the resource group name.');
    const account = run('account', 'show');
    check(
        account.environmentName === 'AzureCloud' && guid.test(account.id) && guid.test(account.tenantId),
        'Select the intended Azure public cloud subscription.'
    );
    const read = (url: string, resource = arm) =>
        run('rest', '--method', 'get', '--url', url, '--resource', resource, '--subscription', account.id);
    const base = 'subscriptions/' + account.id + '/resourceGroups/' + rg;
    const prefix = arm + base + '/providers/';
    for (const id of new Set([p.vault, p.foundryVault])) {
        if (!id) continue;
        const vault = read(arm + id.slice(1) + '?api-version=2023-07-01');
        check(
            vault.properties?.tenantId === account.tenantId &&
                vault.properties?.enabledForTemplateDeployment === true,
            'Enable ARM template deployment on each OAuth client Key Vault in this tenant.'
        );
    }
    const apim = prefix + 'Microsoft.ApiManagement/service/' + p.apim;
    const gateway = read(apim + apimVersion);
    check(
        gateway.identity?.type?.includes('SystemAssigned') &&
            guid.test(gateway.identity.principalId) &&
            gateway.identity.tenantId === account.tenantId &&
            gateway.properties?.provisioningState === 'Succeeded',
        'Wait for APIM with its system identity enabled in this tenant.'
    );
    const diagnostics = read(apim + '/diagnostics' + apimVersion);
    check(
        !diagnostics.nextLink && diagnostics.value?.length === 0,
        'Use a dedicated gateway without inherited request or response diagnostics.'
    );
    const apis = read(apim + '/apis' + apimVersion);
    check(!apis.nextLink && Array.isArray(apis.value), 'Inspect gateway API inventory before deployment.');
    for (const api of apis.value) {
        const reserved = api.name === 'remote-ahp-enterprise' || api.name === 'remote-ahp-hooks';
        const path = api.properties?.path;
        if (!reserved && path !== 'enterprise' && path !== 'enterprise-hooks') continue;
        check(
            (api.name === 'remote-ahp-enterprise'
                ? path === 'enterprise'
                : api.name === 'remote-ahp-hooks' && path === 'enterprise-hooks') &&
                !api.properties.serviceUrl,
            'A reserved API path or identifier is already in use.'
        );
        const diag = read(apim + '/apis/' + api.name + '/diagnostics' + apimVersion);
        check(!diag.nextLink && diag.value?.length === 0, 'Disable diagnostics on the Remote AHP APIs.');
        if (!p.delegated) {
            // Incremental ARM deployments leave operations from the old profile intact.
            const ops = read(apim + '/apis/' + api.name + '/operations' + apimVersion);
            check(!ops.nextLink && Array.isArray(ops.value) && ops.value.every((op: any) =>
                !/^(inference|foundry-.*)$/i.test(op.name) &&
                !/^\/foundry(?:\/|$)/i.test(op.properties?.urlTemplate)),
                'Retire delegated Foundry operations before switching the gateway to another mode.');
        }
    }
    const redirect = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + p.apim;
    const providers = providerNames(apim + '/authorizationProviders', read);
    check(p.delegated || !providers.has('remote-ahp-foundry'),
        'Retire the delegated Foundry provider and credentials before switching the gateway to another mode.');
    for (const [name, clientId, resourceUri] of [
        ['remote-ahp-git', p.git, 'https://app.vssps.visualstudio.com'],
        ['remote-ahp-foundry', p.foundryClientId, 'api://' + p.foundryApplicationId]
    ]) {
        if (!providers.has(name)) continue;
        const current = read(apim + '/authorizationProviders/' + name + apimVersion).properties;
        const code = current.oauth2?.grantTypes?.authorizationCode;
        check(
            current.identityProvider === 'aad' &&
                current.oauth2?.redirectUrl === redirect &&
                code?.tenantId === account.tenantId &&
                code.clientId === clientId &&
                code.resourceUri === resourceUri,
            'Resolve conflicting Credential Manager provider before deployment.'
        );
    }
    const group = read(prefix + 'Microsoft.App/sandboxGroups/' + p.group + '?api-version=2026-07-01');
    const identityBase = '/' + base + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/';
    const identity = read(arm + identityBase.slice(1) + p.proxy + '?api-version=2023-01-31');
    const expected = [p.proxy, ...p.owners.map(({ name }) => name)].map(name => (identityBase + name).toLowerCase());
    const ids = Object.keys(group.identity?.userAssignedIdentities ?? {}).map(id => id.toLowerCase());
    check(
        group.identity?.type === 'UserAssigned' &&
            ids.length === expected.length && expected.every(id => ids.includes(id)) &&
            guid.test(identity.properties?.clientId?.toLowerCase()) &&
            guid.test(identity.properties?.principalId?.toLowerCase()),
        'Attach only the dedicated webhook identity and the configured Foundry identities to the group.'
    );
    const foundryPrincipals = verifyInference(
        p, rg, account.id, account.tenantId, identityBase, identity.properties.principalId.toLowerCase(), read
    );
    const region = group.location.toLowerCase().replaceAll(' ', '');
    check(/^[a-z][a-z0-9]{1,62}$/.test(region), 'Unexpected ACA location.');
    const host = 'https://management.' + region + '.azuredevcompute.io';
    const {
        environmentId: environment,
        managementEndpoint,
        publicNetworkAccess,
        defaultDomain,
        provisioningState
    } = group.properties;
    check(
        provisioningState === 'Succeeded' &&
            (!managementEndpoint || managementEndpoint === host || managementEndpoint === host + '/'),
        'Verify the group state and regional management endpoint.'
    );
    check(
        environment
            ? publicNetworkAccess === 'Disabled' && defaultDomain === p.domain
            : !p.domain && !defaultDomain && (publicNetworkAccess ?? 'Enabled') === 'Enabled',
        'Match private settings to the group environment.'
    );
    if (environment) {
        check(
            /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[a-z0-9_.-]+\/providers\/Microsoft\.App\/managedEnvironments\/[a-z0-9-]+$/i.test(
                environment
            ) && p.domain.endsWith('.' + region + '.azurecontainerapps.io'),
            'Unexpected private environment or region.'
        );
        const env = read(arm + environment.slice(1) + '?api-version=2026-07-01');
        check(
            env.properties?.publicNetworkAccess === 'Disabled' && env.properties.defaultDomain === p.domain,
            'Verify the private environment domain and disable public access.'
        );
    }
    const endpoint = host + '/' + base + '/sandboxGroups/' + p.group;
    const disk = read(endpoint + '/diskimages/' + p.disk + acaVersion, aca);
    check(
        disk.id === p.disk && disk.status?.state === 'Ready' && disk.isPublic !== true,
        'Use a ready private Agent Host disk.'
    );
    const inventory = read(endpoint + '/sandboxes' + acaVersion, aca);
    check(
        !inventory.nextLink && inventory.value?.length === 0,
        'Drain the dedicated group before deploying or replacing the Managed Mode profile.'
    );

    const app = (id: string) => read(graph + "v1.0/applications(appId='" + id + "')", graph);
    const api = app(p.api),
        hook = app(p.hook),
        git = app(p.git);
    for (const application of [api, hook, git]) {
        check(application.signInAudience === 'AzureADMyOrg', 'Use single-tenant applications.');
    }
    for (const audience of [api, hook]) {
        check(
            audience.identifierUris?.includes('api://' + audience.appId) &&
                audience.api?.requestedAccessTokenVersion !== 2,
            'Set the api://<app-id> identifier URI and v1 access tokens on the two gateway APIs.'
        );
    }
    const scope = api.api.oauth2PermissionScopes.find((s: any) => s.value === 'Sandbox.Use' && s.isEnabled);
    check(
        scope &&
            [cli, p.editor].every((client) =>
                api.api.preAuthorizedApplications?.some(
                    (a: any) => a.appId === client && a.delegatedPermissionIds.includes(scope.id)
                )
            ),
        'Expose Sandbox.Use and preauthorize Azure CLI and the configured editor client on the provisioning API.'
    );
    const principal = read(
        graph + "v1.0/servicePrincipals(appId='" + p.api + "')?$select=appRoleAssignmentRequired",
        graph
    );
    check(
        principal.appRoleAssignmentRequired === true &&
            api.appRoles?.some(
                (role: any) =>
                    role.value === 'Sandbox.Developer' &&
                    role.isEnabled &&
                    role.allowedMemberTypes?.includes('User')
            ),
        'Enable the Sandbox.Developer user role and require assignment on the provisioning enterprise application.'
    );
    check(
        git.web?.redirectUris?.includes(redirect) &&
            git.requiredResourceAccess?.some(
                (r: any) =>
                    r.resourceAppId === azureDevOps && r.resourceAccess.some((s: any) => s.type === 'Scope')
            ),
        'Check the Credential Manager redirect and delegated Azure DevOps permissions.'
    );
    if (p.delegated) verifyDelegation(p, redirect, app, read);
    return {
        subscription: account.id,
        tenantId: account.tenantId,
        region,
        endpoint: 'https://' + p.apim + '.azure-api.net/enterprise',
        applicationId: p.api,
        ...(foundryPrincipals && { foundryPrincipals })
    };
}

if (import.meta.main) {
    try {
        const [rg, file] = process.argv.slice(2);
        check(
            process.argv.length === 4,
            'Usage: node preflight.mts <resource-group|--offline> <parameters.json>'
        );
        const p = parameters(JSON.parse(readFileSync(file, 'utf8')));
        console.log(rg === '--offline' ? 'Local parameters valid.' : JSON.stringify(preflight(rg, p), null, 2));
    } catch (error) {
        console.error(
            error instanceof PreflightError
                ? error.message
                : 'Preflight failed. Review the parameter file and Azure responses.'
        );
        process.exitCode = 1;
    }
}
