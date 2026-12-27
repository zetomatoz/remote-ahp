// Deploy only into a fresh, dedicated resource group tagged remoteAhpPilot=<run>.
// The OBO webhook writes timing evidence. Foundry access and diagnostics are separate.
@description('Twelve lowercase hex characters chosen once per pilot.')
@minLength(12)
@maxLength(12)
param run string

@description('Tenant-local object ID of the trusted user running the sandbox operator.')
@minLength(36)
@maxLength(36)
param operatorObjectId string

@minLength(1)
param publisherEmail string
@minLength(1)
param publisherName string = 'Remote AHP'
param location string = resourceGroup().location

var validRun = empty(filter(range(0, length(run)), i => !contains('0123456789abcdef', substring(run, i, 1))))
var suffix = validRun && resourceGroup().tags.?remoteAhpPilot == run ? run : fail('Use a dedicated group tagged remoteAhpPilot with the same 12 lowercase hex characters as run.')
var tags = { remoteAhpPilot: suffix }
var groupName = 'ahpsg${suffix}'

resource proxy 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${groupName}-egress'
  location: location
  tags: tags
}

resource group 'Microsoft.App/sandboxGroups@2026-07-01' = {
  name: groupName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${proxy.id}': {} }
  }
  properties: {}
}

resource gateway 'Microsoft.ApiManagement/service@2024-05-01' = {
  name: 'ahpgw${suffix}'
  location: location
  tags: tags
  identity: { type: 'SystemAssigned' }
  sku: { name: 'Consumption', capacity: 0 }
  properties: {
    publisherName: publisherName
    publisherEmail: publisherEmail
  }
}

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'ahplogs${suffix}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: 1 }
  }
}

resource account 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'ahpobo${suffix}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
    minimumTlsVersion: 'TLS1_2'
  }
}

resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' existing = {
  parent: account
  name: 'default'
}

resource evidence 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobs
  name: 'evidence'
  properties: { publicAccess: 'None' }
}

// Container Apps SandboxGroup Data Owner on this disposable group only.
var dataOwner = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'c24cf47c-5077-412d-a19c-45202126392c')
resource operator 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: group
  name: guid(group.id, operatorObjectId, dataOwner)
  properties: {
    principalId: operatorObjectId
    principalType: 'User'
    roleDefinitionId: dataOwner
  }
}

// Storage Blob Data Contributor and Reader apply only to the evidence container.
var contributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
resource evidenceWriter 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: evidence
  name: guid(evidence.id, gateway.id, contributor)
  properties: {
    principalId: gateway.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: contributor
  }
}

var reader = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1')
resource evidenceReader 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: evidence
  name: guid(evidence.id, operatorObjectId, reader)
  properties: {
    principalId: operatorObjectId
    principalType: 'User'
    roleDefinitionId: reader
  }
}

output sandboxGroupId string = group.id
output webhookIdentityId string = proxy.id
output webhookClientId string = proxy.properties.clientId
output webhookPrincipalId string = proxy.properties.principalId
output apimName string = gateway.name
output principalId string = gateway.identity.principalId
output credentialManagerRedirectUri string = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/${gateway.name}'
output evidenceAccount string = account.name
output workspaceId string = workspace.id
output workspaceCustomerId string = workspace.properties.customerId
