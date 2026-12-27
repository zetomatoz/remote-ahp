// Exercise the deployment checks without credentials, Azure resources or network access.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parameters, preflight } from './preflight.mts';

const example = () => JSON.parse(readFileSync(new URL('example.json', import.meta.url), 'utf8'));
const withFoundry = () => JSON.parse(readFileSync(new URL('example-foundry.json', import.meta.url), 'utf8'));
const withDelegation = () => JSON.parse(readFileSync(new URL('example-delegated.json', import.meta.url), 'utf8'));
const config = parameters(example());
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const group = 'rg-platform';
const base = '/subscriptions/' + id + '/resourceGroups/' + group;
const identity = base + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/' + config.proxy;
const privateDomain = 'contoso.westeurope.azurecontainerapps.io';
const client = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';

function fixture() {
    const app = (appId: string) => ({
        appId,
        signInAudience: 'AzureADMyOrg',
        identifierUris: ['api://' + appId],
        api: {}
    });
    const redirect = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + config.apim;
    const responses: Record<string, any> = {
        '/vaults/': { properties: { tenantId: id, enabledForTemplateDeployment: true } },
        ['/service/' + config.apim + '?']: {
            properties: { provisioningState: 'Succeeded' },
            identity: { type: 'SystemAssigned', principalId: id, tenantId: id }
        },
        '/diagnostics?': { value: [] },
        '/apis?': { value: [] },
        '/authorizationProviders?': { value: [] },
        '/authorizationProviders/remote-ahp-git?': {
            properties: {
                identityProvider: 'aad',
                oauth2: {
                    redirectUrl: redirect,
                    grantTypes: {
                        authorizationCode: {
                            clientId: config.git,
                            tenantId: id,
                            resourceUri: 'https://app.vssps.visualstudio.com'
                        }
                    }
                }
            }
        },
        ['/Microsoft.App/sandboxGroups/' + config.group + '?']: {
            identity: { type: 'UserAssigned', userAssignedIdentities: { [identity]: {} } },
            location: 'West Europe',
            properties: { provisioningState: 'Succeeded' }
        },
        [identity + '?']: { properties: { clientId: id, principalId: id } },
        '/managedEnvironments/': {
            properties: { publicNetworkAccess: 'Disabled', defaultDomain: privateDomain }
        },
        '/diskimages/': { id: config.disk, status: { state: 'Ready' }, isPublic: false },
        '/sandboxes?': { value: [] },
        ["/applications(appId='" + config.api + "')"]: {
            ...app(config.api),
            appRoles: [{ isEnabled: true, value: 'Sandbox.Developer', allowedMemberTypes: ['User'] }],
            api: {
                oauth2PermissionScopes: [{ id, value: 'Sandbox.Use', isEnabled: true }],
                preAuthorizedApplications: [{ appId: config.editor, delegatedPermissionIds: [id] }]
            }
        },
        ["/applications(appId='" + config.hook + "')"]: app(config.hook),
        ["/applications(appId='" + config.git + "')"]: {
            ...app(config.git),
            web: { redirectUris: [redirect] },
            requiredResourceAccess: [
                { resourceAppId: '499b84ac-1321-427f-aa17-267ca6975798', resourceAccess: [{ type: 'Scope' }] }
            ]
        },
        '/servicePrincipals(': { appRoleAssignmentRequired: true }
    };
    const run = (...args: string[]) => {
        if (args[0] === 'account') return { environmentName: 'AzureCloud', id, tenantId: id };
        assert.deepEqual(args.slice(0, 4), ['rest', '--method', 'get', '--url']);
        const url = args[4];
        const host = new URL(url).origin;
        const scope =
            host === 'https://management.westeurope.azuredevcompute.io'
                ? 'https://management.azuredevcompute.io'
                : host + '/';
        assert(
            [
                'https://management.azuredevcompute.io',
                'https://management.azure.com/',
                'https://graph.microsoft.com/'
            ].includes(scope)
        );
        assert.deepEqual(args.slice(5), ['--resource', scope, '--subscription', id]);
        assert.doesNotMatch(url, /\/secrets|\/keys|\/tokens/);
        const key = Object.keys(responses).sort((a,b) => b.length - a.length).find((k) => url.includes(k));
        assert(key, 'Unexpected request ' + url);
        return responses[key];
    };
    return {
        run,
        responses,
        groupInfo: responses['/Microsoft.App/sandboxGroups/' + config.group + '?'],
        api: responses["/applications(appId='" + config.api + "')"]
    };
}

test('allow a canonical tenant profile and a Key Vault reference only', () => {
    assert.equal(config.proxy, config.group + '-egress');
    for (const [key, value] of [
        ['repositoryUrl', 'https://dev.azure.com/org/project/_git/repo?ref=branch'],
        ['repositoryUrl', 'https://dev.azure.com/org/../_git/repo'],
        ['repositoryUrl', 'https://dev.azure.com/org/project/_git/repo;echo'],
        ['repositoryUrl', 'https://user@dev.azure.com/org/proj/_git/repo'],
        ['privateDomain', privateDomain],
        ['privateIp', '127.0.0.1'],
        ['gitClientSecret', 'literal'],
        ['editorClientId', config.api],
        ['tenantOverride', id]
    ]) {
        const file = example();
        file.parameters[key] = { value };
        assert.throws(() => parameters(file));
    }
});

test('read public and private group configuration, matching the exact management host and developer role', () => {
    const { run, responses, groupInfo, api } = fixture();
    assert.equal(preflight(group, config, run).region, 'westeurope');
    const file = example();
    Object.assign(file.parameters, {
        privateDomain: { value: privateDomain },
        privateIp: { value: '10.1.2.3' },
        editorClientId: { value: client }
    });
    const privateConfig = parameters(file);
    assert.throws(() => preflight(group, privateConfig, run), /private settings/);
    Object.assign(groupInfo.properties, {
        environmentId: base + '/providers/Microsoft.App/managedEnvironments/platform',
        publicNetworkAccess: 'Disabled',
        defaultDomain: privateDomain
    });
    assert.throws(() => preflight(group, privateConfig, run), /editor client/);
    api.api.preAuthorizedApplications.push({ appId: client, delegatedPermissionIds: [id] });
    responses['/authorizationProviders?'].value.push({ name: 'remote-ahp-git' });
    assert.equal(
        preflight(group, privateConfig, run).endpoint,
        'https://' + config.apim + '.azure-api.net/enterprise'
    );
    responses['/authorizationProviders/remote-ahp-git?'].properties.identityProvider = 'oauth2';
    assert.throws(() => preflight(group, privateConfig, run), /provider/);
});

test('refuse unsafe or ambiguous platform state before deployment', () => {
    for (const mutate of [
        ({ responses }) => (responses['/vaults/'].properties.enabledForTemplateDeployment = false),
        ({ responses }) => responses['/diagnostics?'].value.push({}),
        ({ responses }) =>
            responses['/apis?'].value.push({ name: 'other', properties: { path: 'enterprise' } }),
        ({ responses }) => (responses['/diskimages/'].isPublic = true),
        ({ responses }) => (responses['/sandboxes?'].nextLink = 'https://unexpected.example'),
        ({ responses }) => (responses['/servicePrincipals('].appRoleAssignmentRequired = false),
        ({ api }) => (api.appRoles[0].isEnabled = false),
        ({ groupInfo }) => (groupInfo.identity.userAssignedIdentities.other = {}),
        ({ groupInfo }) => (groupInfo.properties.managementEndpoint = 'https://unexpected.example')
    ] as Array<(f: ReturnType<typeof fixture>) => void>) {
        const f = fixture();
        mutate(f);
        assert.throws(() => preflight(group, config, f.run));
    }
});

test('require one complete inference profile and unique identity per developer', () => {
    const owner = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    for (const [key, value] of [
        ['foundryAccount', 'MyAccount'],
        ['foundryAccount', 'contoso.services.ai.azure.com'],
        ['foundryAccount', 'none'],
        ['foundryAccount', ''],
        ['foundryResourceGroup', '../outside'],
        ['foundryDeployment', 'model/v1'],
        ['foundryDeployment', 'model"'],
        ['foundryDeployment', '-invalid'],
        ['foundryDeployment', 'none'],
        ['foundryIdentities', null],
        ['foundryIdentities', []],
        ['foundryIdentities', {}],
        ['foundryIdentities', { [owner]: config.proxy.toUpperCase() }],
        ['foundryIdentities', { [owner]: 'model-A', [client]: 'model-a' }],
        ['foundryIdentities', { [owner.toUpperCase()]: 'model-a' }],
        ['foundryIdentities', { [owner]: '/subscriptions/elsewhere' }],
        ['foundryIdentities', { [owner]: '-invalid-identity' }],
        ['foundryIdentities', { [owner]: 123 }],
        ['foundryIdentities', Object.fromEntries(Array.from({length: 9}, (_, i) => [i + owner.slice(1), 'model-' + i]))]
    ] as [string, unknown][]) {
        const file = withFoundry();
        file.parameters[key] = { value };
        assert.throws(() => parameters(file), /Foundry|developer/);
    }
    const file = withFoundry();
    delete file.parameters.foundryResourceGroup;
    assert.equal(parameters(file).owners.length, 2);
});

function foundryFixture(input = withFoundry()) {
    const { run, responses, groupInfo } = fixture();
    const p = parameters(input);
    const scope = '/subscriptions/' + id + '/resourceGroups/rg-models/providers/Microsoft.CognitiveServices/accounts/contosomodels';
    const account = { kind: 'AIServices', properties: { provisioningState: 'Succeeded', customSubDomainName: 'contosomodels' } };
    const model = { name: 'gpt-5-nano', properties: { provisioningState: 'Succeeded', model: { format: 'OpenAI' } } };
    const identities = p.owners.map(({name}, index) => {
        const path = base + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/' + name;
        groupInfo.identity.userAssignedIdentities[path.toLowerCase()] = {};
        const principalId = (index + 1) + client.slice(1);
        return responses[path + '?'] = { properties: { principalId, tenantId: id } };
    });
    const roles = identities.map(mi => ({ properties: {
        principalId: mi.properties.principalId, scope,
        roleDefinitionId: '/subscriptions/' + id + '/providers/Microsoft.Authorization/roleDefinitions/5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
    }}));
    responses[scope + '?'] = account;
    responses[scope + '/deployments/gpt-5-nano?'] = model;
    responses[scope + '/providers/Microsoft.Authorization/roleAssignments?'] = { value: roles };
    return { run, p, groupInfo, account, model, identities, roles, responses };
}

test('check the exact mounted identity set, inference principals, account, deployment and scoped role grants', () => {
    const ok = foundryFixture();
    ok.roles[0].properties.principalId = ok.roles[0].properties.principalId.toUpperCase();
    ok.roles[0].properties.scope = ok.roles[0].properties.scope.toUpperCase();
    ok.identities[1].properties.tenantId = id.toUpperCase();
    const result = preflight(group, ok.p, ok.run);
    assert.equal(result.tenantId, id);
    assert.deepEqual(result.foundryPrincipals, {
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa': ok.identities[0].properties.principalId,
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb': ok.identities[1].properties.principalId
    });
    assert.throws(() => preflight(group, config, ok.run), /identities/);
    assert.throws(() => preflight(group, ok.p, fixture().run), /identities/);
    for (const mutate of [
        f => f.groupInfo.identity.userAssignedIdentities.extra = {},
        f => f.account.properties.customSubDomainName = 'other',
        f => f.account.kind = 'Other',
        f => f.model.name = 'other',
        f => f.model.properties.provisioningState = 'Creating',
        f => f.model.properties.model.format = 'Other',
        f => f.identities[0].properties.principalId = id,
        f => f.identities[0].properties.tenantId = client,
        f => f.identities[1].properties.principalId = f.identities[0].properties.principalId,
        f => f.roles.pop(),
        f => f.roles[0].properties.scope = base,
        f => f.roles[1].properties.roleDefinitionId = 'another role'
    ] as Array<(f: ReturnType<typeof foundryFixture>) => void>) {
        const f = foundryFixture();
        mutate(f);
        assert.throws(() => preflight(group, f.p, f.run), /identit|Foundry/);
    }
});

test('inspect all Credential Manager pages on an existing gateway and refuse out-of-scope links', () => {
    const { run, responses } = fixture();
    const endpoint = 'https://management.azure.com' + base + '/providers/Microsoft.ApiManagement/service/' +
        config.apim + '/authorizationProviders?api-version=2024-05-01';
    const second = endpoint + '&%24skipToken=fixture';
    responses['/authorizationProviders?'].nextLink = second;
    const page = { value: [{ name: 'remote-ahp-git' }], nextLink: '' };
    const paged = (...args: string[]) => args[4] === second ? page : run(...args);
    assert.equal(preflight(group, config, paged).region, 'westeurope');
    responses['/authorizationProviders/remote-ahp-git?'].properties.identityProvider = 'oauth2';
    assert.throws(() => preflight(group, config, paged), /conflicting Credential Manager/);
    page.nextLink = second;
    for (const link of [second, second.replace('management.azure.com', 'example.org'),
        second.replace('authorizationProviders', 'apis'), second + '&extra=1']) {
        responses['/authorizationProviders?'].nextLink = link;
        assert.throws(() => preflight(group, config, paged), /inventory/);
    }
});

test('require isolated credentials for delegated inference and reject mixed profiles', () => {
    const example = withDelegation();
    const valid = parameters(example);
    assert.equal(valid.delegated, true);
    assert.equal(valid.owners.length, 0);
    assert.equal(parameters(withFoundry()).delegated, false);
    assert.equal(config.delegated, false);
    for (const key of ['foundryAccount', 'foundryDeployment', 'foundryClientId',
        'foundryApplicationId', 'foundryClientSecret', 'foundrySecretId']) {
        const file = withDelegation();
        delete file.parameters[key];
        assert.throws(() => parameters(file));
    }
    for (const key of ['foundryApplicationId', 'foundryClientId']) {
        for (const duplicate of [config.api, config.git, config.hook, config.editor, client, 'Non-GUID']) {
            const file = withDelegation();
            file.parameters.editorClientId = { value: client };
            file.parameters[key].value = duplicate;
            assert.throws(() => parameters(file), /application IDs/);
        }
    }
    const gitUri = 'https://contoso-platform.vault.azure.net/secrets/remote-ahp-git';
    for (const [key, value] of [
        ['foundryClientId', { value: valid.foundryApplicationId }],
        ['foundryClientSecret', { value: 'unsafe-literal' }],
        ['foundryClientSecret', example.parameters.gitClientSecret],
        ['foundrySecretId', { value: gitUri }],
        ['foundrySecretId', { value: gitUri.replace('remote-ahp-git', 'remote-ahp-foundry-client') }],
        ['foundrySecretId', { value: 'https://contoso-obo.vault.azure.net/secrets/secret/version' }],
        ['foundrySecretId', { value: 'https://contoso-obo.vault.azure.net/secrets/secret?test' }],
        ['foundrySecretId', { value: 'https://contoso-obo.vault.azure.net.evil/secrets/secret' }],
        ['foundrySecretId', { value: 'http://bad.vault.azure.net/secrets/name' }],
        ['foundryIdentities', withFoundry().parameters.foundryIdentities]
    ] as [string, unknown][]) {
        const file = withDelegation();
        file.parameters[key] = value;
        assert.throws(() => parameters(file));
    }
});

function delegatedFixture() {
    const f = foundryFixture(withDelegation());
    const { p, responses } = f;
    const cognitive = '7d312290-28c8-473c-a0ed-8e53749b6d6d';
    const impersonation = '5f1e8914-a52b-429f-9324-91b92b81adaf';
    const permission = (resourceAppId: string, id: string) =>
        [{ resourceAppId, resourceAccess: [{ id, type: 'Scope' }] }];
    const redirect = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + p.apim;
    const client = responses["/applications(appId='" + p.foundryClientId + "')"] = {
        appId: p.foundryClientId, signInAudience: 'AzureADMyOrg', web: { redirectUris: [redirect] },
        requiredResourceAccess: permission(p.foundryApplicationId, id)
    };
    const middle = responses["/applications(appId='" + p.foundryApplicationId + "')"] = {
        appId: p.foundryApplicationId, signInAudience: 'AzureADMyOrg', identifierUris: ['api://' + p.foundryApplicationId],
        api: { requestedAccessTokenVersion: 1, oauth2PermissionScopes: [{ id, value: 'Inference.Use', isEnabled: true }] },
        requiredResourceAccess: permission(cognitive, impersonation)
    };
    const principals = [client.appId, middle.appId, cognitive].map(appId =>
        responses["/servicePrincipals(appId='" + appId + "')"] = {
            appId, accountEnabled: true,
            oauth2PermissionScopes: [{ id: impersonation, value: 'user_impersonation', isEnabled: true }]
        });
    responses['/authorizationProviders?'].value.push({ name: 'remote-ahp-foundry' });
    const code = { clientId: client.appId, resourceUri: 'api://' + middle.appId, tenantId: id };
    responses['/authorizationProviders/remote-ahp-foundry?'] = { properties: {
        identityProvider: 'aad', oauth2: { redirectUrl: redirect, grantTypes: { authorizationCode: code } }
    } };
    return { ...f, client, middle, principals, code };
}

test('delegated inference checks the precise OAuth exchange and requires only the proxy identity', () => {
    const f = delegatedFixture();
    assert.equal(preflight(group, f.p, f.run).foundryPrincipals, undefined);
    f.responses['/authorizationProviders?'].value = [];
    assert.equal(preflight(group, f.p, f.run).region, 'westeurope');
    for (const mutate of [
        f => f.client.signInAudience = 'AzureADMultipleOrgs',
        f => f.client.web.redirectUris.push('https://other.example/'),
        f => f.client.requiredResourceAccess[0].resourceAppId = config.git,
        f => f.client.requiredResourceAccess[0].resourceAccess[0].id = config.api,
        f => f.middle.api.requestedAccessTokenVersion = 2,
        f => f.middle.api.oauth2PermissionScopes[0].isEnabled = false,
        f => f.middle.api.oauth2PermissionScopes[0].value = 'Sandbox.Use',
        f => f.middle.requiredResourceAccess[0].resourceAccess[0].type = 'Role',
        f => f.middle.requiredResourceAccess.push(f.client.requiredResourceAccess[0]),
        f => f.principals[0].accountEnabled = false,
        f => f.principals[2].oauth2PermissionScopes[0].isEnabled = false,
        f => f.code.clientId = config.git,
        f => f.code.resourceUri = 'https://cognitiveservices.azure.com',
        f => f.code.tenantId = config.api,
        f => f.model.name = 'another-model',
        f => f.groupInfo.identity.userAssignedIdentities.extra = {}
    ] as Array<(f: ReturnType<typeof delegatedFixture>) => void>) {
        const bad = delegatedFixture();
        mutate(bad);
        assert.throws(() => preflight(group, bad.p, bad.run), /Foundry|Credential Manager|identities/);
    }
});

test('verify both deployment vaults without requesting any secret or reading the runtime credential', () => {
    const file = withDelegation();
    const reference = file.parameters.foundryClientSecret.reference;
    reference.keyVault.id = reference.keyVault.id.replace('contoso-platform', 'contoso-oauth');
    const f = delegatedFixture();
    const p = parameters(file);
    f.responses['/vaults/contoso-oauth?'] = { properties: { tenantId: id, enabledForTemplateDeployment: false } };
    assert.throws(() => preflight(group, p, f.run), /Key Vault/);
    f.responses['/vaults/contoso-oauth?'].properties.enabledForTemplateDeployment = true;
    assert.equal(preflight(group, p, f.run).region, 'westeurope');
});

test('block stale delegated credentials and operations on incremental deployments', () => {
    const f = delegatedFixture();
    assert.throws(() => preflight(group, config, f.run), /Retire.*provider/);
    f.responses['/authorizationProviders?'].value = [];
    f.responses['/apis?'].value.push({ name: 'remote-ahp-hooks', properties: { path: 'enterprise-hooks' } });
    const ops = f.responses['/operations?'] = { value: [{ name: 'inference', properties: { urlTemplate: '/foundry' } }] };
    assert.throws(() => preflight(group, config, f.run), /Retire.*operations/);
    ops.value[0] = { name: 'webhook', properties: { urlTemplate: '/git/{access}/{until}' } };
    assert.equal(preflight(group, config, f.run).region, 'westeurope');
});
