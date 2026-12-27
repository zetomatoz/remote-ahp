// Deploy to the RG of a dedicated, trusted APIM gateway, ACA sandbox group and egress identity.
// Direct Mode requires none of these resources. Run preflight.mts before deployment.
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

// Named values are interpolated into policy expressions and the fixed checkout command.
// Restrict characters here too, in case an operator skips the full preflight.
func safe(value string, alphabet string) bool => !empty(value) && empty(filter(range(0, length(value)), i => !contains(alphabet, toLower(substring(value, i, 1)))))
func checkedId(value string) string => safe(value, '0123456789abcdef-') ? toLower(value) : fail('Invalid Managed Mode identifier.')
func safeName(value string) bool => safe(value, 'abcdefghijklmnopqrstuvwxyz0123456789_.-') && !contains(value, '..')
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

// ARM checks accessPolicies/write, but rejects that literal in custom roles.
// The catalog's permission/write failed authorization in DEV. Keep the child-write
// wildcard scoped to the dedicated Git provider through the enrollment assignment.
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
  'ahp-hook-api': checkedId(webhookAppId)
  'ahp-hook-url': '${platformUrl}/enterprise-hooks/git'
  'ahp-apim': gateway.id
  'ahp-apim-oid': gateway.identity.principalId
  'ahp-login-host': 'logic-apis-${serviceRegion}.consent.azure-apim.net'
}

// Do not put any secret, token or developer-owned connection in a named value.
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
  'ahp-hook-api'
  'ahp-hook-url'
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
resource common 'Microsoft.ApiManagement/service/apis/policies@2024-05-01' = {
  parent: enterprise
  name: 'policy'
  properties: {
    format: 'xml'
    value: replace(loadTextContent('policies/common.xml'), '__WORKSPACE__', loadTextContent('policies/workspace.xml'))
  }
  dependsOn: [values]
}

var operations = [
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
]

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
var provisioningPolicy = loadTextContent('policies/sandbox.xml')

resource checks 'Microsoft.ApiManagement/service/apis/operations/policies@2024-05-01' = [for (op,i) in operations: {
  parent: management[i]
  name: 'policy'
  properties: {
    format: 'xml'
    value: startsWith(op.id, 'git-') ? enrollmentPolicy : provisioningPolicy
  }
  dependsOn: [enrollment, provisioner]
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

resource decision 'Microsoft.ApiManagement/service/apis/operations/policies@2024-05-01' = {
  parent: webhook
  name: 'policy'
  properties: {
    format: 'xml'
    value: replace(loadTextContent('policies/webhook.xml'), '__VERIFY_GIT__', verify)
  }
  dependsOn: [values, enrollment, provisioner]
}

output endpoint string = '${platformUrl}/enterprise'
output tenantId string = tenant().tenantId
output applicationId string = checkedId(provisioningAppId)
output credentialManagerRedirectUri string = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/${gateway.name}'
