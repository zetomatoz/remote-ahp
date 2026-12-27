// Deploy to the RG of a dedicated, trusted APIM gateway, ACA sandbox group and egress identity.
// Direct Mode requires none of these resources. Run preflight.mts before deployment.
import { checkedIdentities, identityMap, isGuid } from './inference.bicep'

param apimName string
param sandboxGroupName string
param webhookIdentityName string = '${sandboxGroupName}-egress'

@description('Ready, private Agent Host disk in this group. No user credentials or workspace files.')
@minLength(36)
@maxLength(36)
param diskImageId string

@description('Single-tenant API exposing Sandbox.Use to the approved public clients.')
@minLength(36)
@maxLength(36)
param provisioningAppId string

@description('Single-tenant API audience for the ACA egress identity.')
@minLength(36)
@maxLength(36)
param webhookAppId string

@description('Single-tenant confidential OAuth application with delegated Azure DevOps access.')
@minLength(36)
@maxLength(36)
param gitClientId string

@secure()
@minLength(1)
param gitClientSecret string

var cliId = '04b07795-8ddb-461a-bbee-02f9e1bf7b46'
@description('Optional approved VS Code public client ID. The default enables Azure CLI only.')
@minLength(36)
@maxLength(36)
param editorClientId string = '04b07795-8ddb-461a-bbee-02f9e1bf7b46'

@description('One exact https://dev.azure.com/organization/project/_git/repository URL.')
@minLength(32)
@maxLength(512)
param repositoryUrl string
@maxLength(253)
param privateDomain string = ''
@maxLength(15)
param privateIp string = ''
@description('Optional approved customer VNet connection for sandbox egress.')
@maxLength(63)
param vnetConnection string = ''

@description('Existing Foundry account with an OpenAI Responses deployment. Omit all Foundry settings for Git only.')
@maxLength(41)
param foundryAccount string = ''
@maxLength(64)
param foundryDeployment string = ''
@description('Optional Foundry resource group in this subscription. Defaults to the sandbox group resource group.')
@maxLength(90)
param foundryResourceGroup string = ''
@description('Tenant-local developer object ID to dedicated inference identity name. Same map as foundation.bicep.')
param foundryIdentities identityMap = {}

@description('Delegated inference only. Dedicated Credential Manager OAuth client for Inference.Use.')
@maxLength(36)
param foundryClientId string = ''
@description('Delegated inference only. Supply the OAuth client credential by ARM Key Vault reference.')
@secure()
param foundryClientSecret string = ''
@description('Delegated inference only. Single-tenant middle-tier API exposing Inference.Use.')
@maxLength(36)
param foundryApplicationId string = ''
@description('Versionless Key Vault secret URI for the middle-tier application, readable by the APIM system identity.')
@secure()
@maxLength(190)
param foundrySecretId string = ''

// Named values are interpolated into policy expressions and the fixed checkout command.
// Restrict characters here too, in case an operator skips the full preflight.
func safe(value string, alphabet string) bool => !empty(value) && empty(filter(range(0, length(value)), i => !contains(alphabet, toLower(substring(value, i, 1)))))
func checkedId(value string) string => safe(value, '0123456789abcdef-') ? toLower(value) : fail('Invalid Managed Mode identifier.')
func safeName(value string) bool => safe(value, 'abcdefghijklmnopqrstuvwxyz0123456789_.-') && !contains(value, '..')
func versionlessSecret(value string) bool => !contains([
  length(split(value, '/')) == 5
  startsWith(value, 'https://')
  split(value, '/')[?3] == 'secrets'
  safe(last(split(value, '/')), 'abcdefghijklmnopqrstuvwxyz0123456789-') && length(last(split(value, '/'))) <= 127
], false)
func vaultName(value string) bool => !contains([
  length(value) >= 3 && length(value) <= 24 && !contains(value, '--')
  safe(value, 'abcdefghijklmnopqrstuvwxyz0123456789-') && toLower(value) == value
  !contains('0123456789-', take(value, 1)) && !endsWith(value, '-')
], false)
var parts = split(repositoryUrl, '/')
var repository = length(parts) == 7 && startsWith(repositoryUrl, 'https://dev.azure.com/') && parts[5] == '_git' && safeName(parts[3]) && safeName(parts[4]) && safeName(parts[6]) ? repositoryUrl : fail('Use an exact Azure Repos HTTPS clone URL.')

resource gateway 'Microsoft.ApiManagement/service@2024-05-01' existing = {
  name: apimName
}

resource group 'Microsoft.App/sandboxGroups@2026-07-01' existing = {
  name: sandboxGroupName
}

resource proxy 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: webhookIdentityName
}

// Do not issue a profile if even one attached identity would be omitted from identitySettings.
var owners = items(checkedIdentities(foundryIdentities, webhookIdentityName))
var modelIds = toObject(owners, entry => entry.key, entry => resourceId('Microsoft.ManagedIdentity/userAssignedIdentities', entry.value))
var expected = concat([toLower(proxy.id)], map(items(modelIds), entry => toLower(entry.value)))
var attached = map(items(group.identity.userAssignedIdentities), entry => toLower(entry.key))
var exact = group.identity.type == 'UserAssigned' && length(attached) == length(expected) && length(intersection(attached, expected)) == length(expected)
var encoded = base64(string(modelIds))
var requested = !empty(foundryClientId) || !empty(foundryApplicationId) || !empty(foundrySecretId) || !empty(foundryClientSecret)
var reserved = map([
  provisioningAppId
  webhookAppId
  gitClientId
  editorClientId
  cliId
  '499b84ac-1321-427f-aa17-267ca6975798' // Azure DevOps
  '7d312290-28c8-473c-a0ed-8e53749b6d6d' // Cognitive Services
], id => toLower(id))
var vaultHost = split(foundrySecretId, '/')[?2] ?? ''
var vault = first(split(vaultHost, '.'))
var validDelegation = !contains([
  empty(owners) && !empty(foundryClientSecret) && foundryClientSecret != gitClientSecret
  isGuid(foundryApplicationId) && isGuid(foundryClientId) && foundryApplicationId != foundryClientId
  !contains(reserved, foundryApplicationId) && !contains(reserved, foundryClientId)
  versionlessSecret(foundrySecretId) && vaultName(vault) && vaultHost == '${vault}${environment().suffixes.keyvaultDns}'
], false)
var delegated = requested && !validDelegation ? fail('Use two dedicated Foundry application IDs, separate client and API credentials, and no identity map for delegated inference.') : requested
var configured = delegated || !empty(owners) || !empty(foundryAccount) || !empty(foundryDeployment) || !empty(foundryResourceGroup)
var invalid = contains([
  delegated || !empty(owners)
  length(foundryAccount) >= 3 && foundryAccount != 'none' && toLower(foundryAccount) == foundryAccount
  safe(foundryAccount, 'abcdefghijklmnopqrstuvwxyz0123456789') && !contains('0123456789', take(foundryAccount, 1))
  safe(foundryDeployment, 'abcdefghijklmnopqrstuvwxyz0123456789_.-') && foundryDeployment != 'none' && !contains('.-', take(foundryDeployment, 1))
  empty(foundryResourceGroup) || (safe(foundryResourceGroup, 'abcdefghijklmnopqrstuvwxyz0123456789_.-') && !endsWith(foundryResourceGroup, '.'))
], false)
var enabled = configured && invalid ? fail('Supply a valid Foundry account and deployment with either dedicated identities or delegated inference.') : configured

resource foundry 'Microsoft.CognitiveServices/accounts@2025-06-01' existing = if (enabled) {
  name: enabled ? foundryAccount : 'unused'
  scope: resourceGroup(empty(foundryResourceGroup) ? resourceGroup().name : foundryResourceGroup)
}
resource deployment 'Microsoft.CognitiveServices/accounts/deployments@2025-06-01' existing = if (enabled) {
  parent: foundry
  name: enabled ? foundryDeployment : 'unused'
}

var ready = enabled ? !contains([
  foundry!.kind == 'AIServices' && foundry!.properties.customSubDomainName == foundryAccount
  foundry!.properties.provisioningState == 'Succeeded'
  deployment!.properties.provisioningState == 'Succeeded' && deployment!.properties.model.format == 'OpenAI'
], false) : true

resource git 'Microsoft.ApiManagement/service/authorizationProviders@2024-05-01' = {
  parent: gateway
  name: 'remote-ahp-git'
  properties: {
    displayName: 'Remote AHP Azure Repos'
    identityProvider: 'aad'
    oauth2: {
      redirectUrl: 'https://authorization-manager.consent.azure-apim.net/redirect/apim/${gateway.name}'
      grantTypes: {
        authorizationCode: {
          tenantId: tenant().tenantId
          clientId: gitClientId
          clientSecret: gitClientSecret
          resourceUri: 'https://app.vssps.visualstudio.com'
        }
      }
    }
  }
}

// The client can obtain a token for this API alone. Only APIM authenticates as
// the API to exchange that assertion for a delegated Cognitive Services token.
resource foundryProvider 'Microsoft.ApiManagement/service/authorizationProviders@2024-05-01' = if (delegated) {
  parent: gateway
  name: 'remote-ahp-foundry'
  properties: {
    displayName: 'Remote AHP delegated Foundry'
    identityProvider: 'aad'
    oauth2: {
      redirectUrl: 'https://authorization-manager.consent.azure-apim.net/redirect/apim/${gateway.name}'
      grantTypes: {
        authorizationCode: {
          tenantId: tenant().tenantId
          clientId: foundryClientId
          clientSecret: foundryClientSecret
          resourceUri: 'api://${foundryApplicationId}'
        }
      }
    }
  }
}

resource foundrySecret 'Microsoft.ApiManagement/service/namedValues@2024-05-01' = if (delegated) {
  parent: gateway
  name: 'ahp-foundry-secret'
  properties: {
    displayName: 'ahp-foundry-secret'
    secret: true
    keyVault: { secretIdentifier: foundrySecretId }
  }
}

// ARM checks accessPolicies/write, but rejects that literal in custom roles.
// The catalog's permission/write failed authorization in DEV. Keep the child-write
// wildcard scoped to each dedicated provider through its enrollment assignment.
resource connectionRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(gateway.id, 'remote-ahp-connections')
  properties: {
    roleName: 'Remote AHP connections (${gateway.name})'
    description: 'Enroll and confirm personal connections within one Remote AHP credential provider.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: [
          'Microsoft.ApiManagement/service/authorizationProviders/read'
          'Microsoft.ApiManagement/service/authorizationProviders/authorizations/read'
          'Microsoft.ApiManagement/service/authorizationProviders/authorizations/write'
          'Microsoft.ApiManagement/service/authorizationProviders/authorizations/getLoginLinks/action'
          'Microsoft.ApiManagement/service/authorizationProviders/authorizations/confirmConsentCode/action'
          'Microsoft.ApiManagement/service/authorizationProviders/authorizations/*/write'
        ]
      }
    ]
  }
}

resource enrollment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(git.id, gateway.id, connectionRole.name)
  scope: git
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', connectionRole.name)
    principalId: gateway.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource foundryEnrollment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (delegated) {
  name: guid(foundryProvider.id, gateway.id, connectionRole.name)
  scope: foundryProvider
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', connectionRole.name)
    principalId: gateway.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

var dataRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'c24cf47c-5077-412d-a19c-45202126392c')
resource provisioner 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: group
  name: guid(group.id, gateway.id, dataRoleId)
  properties: {
    principalId: gateway.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: dataRoleId
  }
}

var region = toLower(replace(group.location, ' ', ''))
var serviceRegion = toLower(replace(gateway.location, ' ', ''))
var groupEndpoint = 'https://management.${region}.azuredevcompute.io${resourceGroup().id}/sandboxGroups/${group.name}'
var network = empty(privateDomain) && empty(privateIp) ? 'public' : (safe(privateDomain, 'abcdefghijklmnopqrstuvwxyz0123456789.-') && endsWith(privateDomain, '.${region}.azurecontainerapps.io') && safe(privateIp, '0123456789.') ? 'private' : fail('Invalid private ingress.'))
var platformUrl = 'https://${gateway.name}.azure-api.net'
var settings = {
  'ahp-tenant': tenant().tenantId
  'ahp-api': checkedId(provisioningAppId)
  'ahp-cli': cliId
  'ahp-editor': checkedId(editorClientId)
  'ahp-group': group.id
  'ahp-endpoint': groupEndpoint
  'ahp-disk': checkedId(diskImageId)
  'ahp-region': region
  'ahp-repository': repository
  'ahp-org': split(repository, '/')[3]
  'ahp-network': network
  'ahp-ip': empty(privateIp) ? 'none' : privateIp
  'ahp-domain': empty(privateDomain) ? 'none' : privateDomain
  'ahp-vnet': empty(vnetConnection) ? 'none' : (safeName(vnetConnection) ? vnetConnection : fail('Invalid VNet connection.'))
  'ahp-proxy-id': proxy.id
  'ahp-proxy-client': proxy.properties.clientId
  'ahp-proxy-oid': proxy.properties.principalId
  'ahp-foundry-account': ready ? (enabled ? foundryAccount : 'none') : fail('Verify the Foundry account, subdomain and OpenAI deployment.')
  'ahp-foundry-deployment': enabled ? foundryDeployment : 'none'
  'ahp-foundry-ids': exact && length(encoded) <= 4096 ? encoded : fail('Check attached identities and the APIM named value size limit.')
  'ahp-foundry-app': delegated ? foundryApplicationId : 'none'
  'ahp-foundry-client': delegated ? foundryClientId : 'none'
  'ahp-foundry-revision': delegated ? uniqueString(tenant().tenantId, foundryApplicationId, foundryClientId, foundryAccount, foundryDeployment) : (enabled ? uniqueString(encoded, foundryAccount, foundryDeployment) : 'none')
  'ahp-hook-api': checkedId(webhookAppId)
  'ahp-hook-url': '${platformUrl}/enterprise-hooks/git'
  'ahp-inference-url': '${platformUrl}/enterprise-hooks/foundry'
  'ahp-apim': gateway.id
  'ahp-apim-oid': gateway.identity.principalId
  'ahp-login-host': 'logic-apis-${serviceRegion}.consent.azure-apim.net'
}

// These settings are public configuration. Keep user credentials and tokens out of all named values.
resource values 'Microsoft.ApiManagement/service/namedValues@2024-05-01' = [for key in [
  'ahp-tenant'
  'ahp-api'
  'ahp-cli'
  'ahp-editor'
  'ahp-group'
  'ahp-endpoint'
  'ahp-disk'
  'ahp-region'
  'ahp-repository'
  'ahp-org'
  'ahp-network'
  'ahp-ip'
  'ahp-domain'
  'ahp-vnet'
  'ahp-proxy-id'
  'ahp-proxy-client'
  'ahp-proxy-oid'
  'ahp-foundry-account'
  'ahp-foundry-deployment'
  'ahp-foundry-ids'
  'ahp-foundry-app'
  'ahp-foundry-client'
  'ahp-foundry-revision'
  'ahp-hook-api'
  'ahp-hook-url'
  'ahp-inference-url'
  'ahp-apim'
  'ahp-apim-oid'
  'ahp-login-host'
]: {
  parent: gateway
  name: key
  properties: {
    displayName: key
    secret: false
    value: settings[key]
  }
}]

// The deployed API ID and routes stay compatible with existing clients.
resource enterprise 'Microsoft.ApiManagement/service/apis@2024-05-01' = {
  parent: gateway
  name: 'remote-ahp-enterprise'
  properties: {
    displayName: 'Remote AHP Managed Mode'
    path: 'enterprise'
    protocols: ['https']
    subscriptionRequired: false
  }
}

// The checked-in policy expressions are XML-escaped, including logical operators and generics.
// The same readback checks guard provisioning and every Git webhook. A failed predicate
// rejects setup (true) or returns an empty owner to the Git decision ("").
var identityCheck = loadTextContent('policies/verify-identities.inc')
var inferenceCheck = loadTextContent('policies/verify-foundry.inc')
// Strip indentation to stay inside the 16 KiB Consumption limit. Keep line breaks.
func assemble(xml string, identities string, inference string, deny string) string => replace(replace(replace(replace(xml, '__VERIFY_IDENTITIES__', identities), '__VERIFY_FOUNDRY__', inference), '__DENY__', deny), '    ', '')
var workspacePolicy = replace(loadTextContent('policies/common.xml'), '__WORKSPACE__', loadTextContent('policies/workspace.xml'))
resource common 'Microsoft.ApiManagement/service/apis/policies@2024-05-01' = {
  parent: enterprise
  name: 'policy'
  properties: {
    format: 'xml'
    value: assemble(workspacePolicy, identityCheck, inferenceCheck, 'true')
  }
  dependsOn: [values]
}

var operations = concat([
  { id: 'profile', method: 'GET', url: '/profile' }
  { id: 'create', method: 'POST', url: '/sandboxes' }
  { id: 'recover', method: 'GET', url: '/requests/{requestId}' }
  { id: 'show', method: 'GET', url: '/sandboxes/{id}' }
  { id: 'start', method: 'POST', url: '/sandboxes/{id}/start' }
  { id: 'activate', method: 'POST', url: '/sandboxes/{id}/activate' }
  { id: 'remove', method: 'DELETE', url: '/sandboxes/{id}' }
  { id: 'read', method: 'POST', url: '/sandboxes/{id}/git/read' }
  { id: 'write', method: 'POST', url: '/sandboxes/{id}/git/write' }
  { id: 'close', method: 'POST', url: '/sandboxes/{id}/git/close' }
  { id: 'checkout', method: 'POST', url: '/sandboxes/{id}/checkout' }
  { id: 'git-status', method: 'GET', url: '/git' }
  { id: 'git-login', method: 'POST', url: '/git/login' }
  { id: 'git-confirm', method: 'POST', url: '/git/confirm' }
], delegated ? [
  { id: 'foundry-status', method: 'GET', url: '/foundry' }
  { id: 'foundry-login', method: 'POST', url: '/foundry/login' }
  { id: 'foundry-confirm', method: 'POST', url: '/foundry/confirm' }
] : [])

resource management 'Microsoft.ApiManagement/service/apis/operations@2024-05-01' = [for operation in operations: {
  parent: enterprise
  name: operation.id
  properties: {
    displayName: operation.id
    method: operation.method
    urlTemplate: operation.url
    templateParameters: contains(operation.url, '{') ? [{
      name: operation.id == 'recover' ? 'requestId' : 'id'
      type: 'string'
      required: true
    }] : []
  }
  dependsOn: [common]
}]

var verify = loadTextContent('policies/verify-git.xml')
var enrollmentPolicy = replace(loadTextContent('policies/connection.xml'), '__VERIFY_GIT__', verify)
var delegationCheck = loadTextContent('policies/verify-delegation.inc')
var foundryConnection = replace(replace(replace(loadTextContent('policies/connection.xml'), 'remote-ahp-git', 'remote-ahp-foundry'), 'git-', 'foundry-'), 'gitVerified', 'foundryVerified')
var foundryEnrollmentPolicy = replace(foundryConnection, '__VERIFY_GIT__', delegationCheck)
var provisioningPolicy = assemble(loadTextContent('policies/sandbox.xml'), identityCheck, inferenceCheck, 'true')

resource checks 'Microsoft.ApiManagement/service/apis/operations/policies@2024-05-01' = [for (op,i) in operations: {
  parent: management[i]
  name: 'policy'
  properties: {
    format: 'xml'
    value: startsWith(op.id, 'git-') ? enrollmentPolicy : (startsWith(op.id, 'foundry-') ? foundryEnrollmentPolicy : provisioningPolicy)
  }
  dependsOn: [enrollment, foundryEnrollment, foundrySecret, provisioner]
}]

resource hooks 'Microsoft.ApiManagement/service/apis@2024-05-01' = {
  parent: gateway
  name: 'remote-ahp-hooks'
  properties: {
    displayName: 'Remote AHP egress decisions'
    path: 'enterprise-hooks'
    protocols: ['https']
    subscriptionRequired: false
  }
}

resource webhook 'Microsoft.ApiManagement/service/apis/operations@2024-05-01' = {
  parent: hooks
  name: 'webhook'
  properties: {
    displayName: 'Authorize a Git request'
    method: 'POST'
    urlTemplate: '/git/{access}/{until}'
    templateParameters: [
      { name: 'access', type: 'string', required: true }
      { name: 'until', type: 'string', required: true }
    ]
  }
}

var hookPolicy = replace(loadTextContent('policies/webhook.xml'), '__VERIFY_GIT__', verify)
resource decision 'Microsoft.ApiManagement/service/apis/operations/policies@2024-05-01' = {
  parent: webhook
  name: 'policy'
  properties: {
    format: 'xml'
    value: assemble(hookPolicy, identityCheck, inferenceCheck, '""')
  }
  dependsOn: [values, enrollment, provisioner]
}

resource inference 'Microsoft.ApiManagement/service/apis/operations@2024-05-01' = if (delegated) {
  parent: hooks
  name: 'inference'
  properties: {
    displayName: 'Authorize a delegated Foundry request'
    method: 'POST'
    urlTemplate: '/foundry'
    templateParameters: []
  }
}

var inferencePolicy = replace(loadTextContent('policies/inference.xml'), '__VERIFY_DELEGATION__', delegationCheck)
resource inferenceDecision 'Microsoft.ApiManagement/service/apis/operations/policies@2024-05-01' = if (delegated) {
  parent: inference
  name: 'policy'
  properties: {
    format: 'xml'
    value: assemble(inferencePolicy, identityCheck, inferenceCheck, '""')
  }
  dependsOn: [values, foundryEnrollment, foundrySecret, provisioner]
}

output endpoint string = '${platformUrl}/enterprise'
output tenantId string = tenant().tenantId
output applicationId string = checkedId(provisioningAppId)
output credentialManagerRedirectUri string = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/${gateway.name}'
