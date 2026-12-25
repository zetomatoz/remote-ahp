// Exercise the deployment checks without credentials, Azure resources or network access.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parameters, preflight } from './preflight.mts';

const example = () => JSON.parse(readFileSync(new URL('example.json', import.meta.url), 'utf8'));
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
        '/userAssignedIdentities/': { properties: { clientId: id, principalId: id } },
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
        const key = Object.keys(responses).find((k) => url.includes(k));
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
