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
const apimVersion = '?api-version=2024-05-01';
const acaVersion = '?api-version=2026-09-01-preview';
const arm = 'https://management.azure.com/';
const graph = 'https://graph.microsoft.com/';
const aca = 'https://management.azuredevcompute.io';

class PreflightError extends Error {}
function check(value: unknown, reason: string): asserts value {
    if (!value) throw new PreflightError(reason);
}

export function parameters(input: any) {
    const p = input?.parameters;
    check(p && typeof p === 'object', 'Use the deployment parameters file format in example.json.');
    const { reference } = p.gitClientSecret ?? {};
    const vault = reference?.keyVault?.id;
    check(
        reference &&
            !('value' in p.gitClientSecret) &&
            typeof vault === 'string' &&
            /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[a-z0-9_.-]{1,90}\/providers\/Microsoft\.KeyVault\/vaults\/[a-z0-9-]{3,24}$/i.test(
                vault
            ) &&
            guid.test(vault.split('/')[2]) &&
            !vault.split('/')[4].endsWith('.') &&
            /^[a-zA-Z0-9-]{1,127}$/.test(reference.secretName ?? ''),
        'Supply only a Key Vault reference for gitClientSecret.'
    );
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
            /^[a-zA-Z0-9_-]{3,128}$/.test(proxy),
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
    check(
        Object.keys(p).every((key) => options.has(key)),
        'Unexpected deployment parameter.'
    );
    return { apim, group, proxy, disk, api, hook, git, editor, domain, vault };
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
    const vault = read(arm + p.vault.slice(1) + '?api-version=2023-07-01');
    check(
        vault.properties?.tenantId === account.tenantId &&
            vault.properties?.enabledForTemplateDeployment === true,
        'Enable ARM template deployment on the selected Key Vault in this tenant.'
    );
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
    }
    const redirect = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + p.apim;
    const providers = read(apim + '/authorizationProviders' + apimVersion);
    check(
        !providers.nextLink && Array.isArray(providers.value),
        'Inspect gateway Credential Manager inventory before deployment.'
    );
    if (providers.value.some((provider: any) => provider.name === 'remote-ahp-git')) {
        const current = read(apim + '/authorizationProviders/remote-ahp-git' + apimVersion).properties;
        const code = current.oauth2?.grantTypes?.authorizationCode;
        check(
            current.identityProvider === 'aad' &&
                current.oauth2?.redirectUrl === redirect &&
                code?.tenantId === account.tenantId &&
                code.clientId === p.git &&
                code.resourceUri === 'https://app.vssps.visualstudio.com',
            'Resolve conflicting Credential Manager provider before deployment.'
        );
    }
    const group = read(prefix + 'Microsoft.App/sandboxGroups/' + p.group + '?api-version=2026-07-01');
    const proxy = prefix + 'Microsoft.ManagedIdentity/userAssignedIdentities/' + p.proxy;
    const identity = read(proxy + '?api-version=2023-01-31');
    const ids = Object.keys(group.identity?.userAssignedIdentities ?? {});
    check(
        group.identity?.type === 'UserAssigned' &&
            ids.length === 1 &&
            ids[0].toLowerCase() === proxy.slice(arm.length - 1).toLowerCase() &&
            guid.test(identity.properties?.clientId) &&
            guid.test(identity.properties?.principalId),
        'The group must have exactly the dedicated egress identity.'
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
    return {
        subscription: account.id,
        tenantId: account.tenantId,
        region,
        endpoint: 'https://' + p.apim + '.azure-api.net/enterprise',
        applicationId: p.api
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
        console.log(rg === '--offline' ? 'Local parameters valid.' : preflight(rg, p));
    } catch (error) {
        console.error(
            error instanceof PreflightError
                ? error.message
                : 'Preflight failed. Review the parameter file and Azure responses.'
        );
        process.exitCode = 1;
    }
}
