// Optional. Create a new group only. Existing groups are referenced, never changed, by main.bicep.
import { checkedIdentities, identityMap } from './inference.bicep'

@description('Unused ACA Sandbox Group name.')
@minLength(2)
param sandboxGroupName string

param location string = resourceGroup().location
param webhookIdentityName string = '${sandboxGroupName}-egress'

@description('Optional map of tenant-local developer object IDs to dedicated Foundry identity names. Use the same map for main.bicep.')
param foundryIdentities identityMap = {}

@description('Approved private ACA environment resource ID. Omit for public Entra-protected ingress.')
param environmentId string = ''

@description('Optional trusted image publisher object ID. Remove this role assignment after preparing the disk.')
param operatorObjectId string = ''

@allowed([
  'User'
  'Group'
  'ServicePrincipal'
])
param operatorPrincipalType string = 'User'

resource proxy 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: webhookIdentityName
  location: location
}

var owners = items(checkedIdentities(foundryIdentities, webhookIdentityName))
resource inference 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = [for entry in owners: {
  name: entry.value
  location: location
}]

resource group 'Microsoft.App/sandboxGroups@2026-07-01' = {
  name: sandboxGroupName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: union({
      '${proxy.id}': {}
    }, toObject(owners, entry => resourceId('Microsoft.ManagedIdentity/userAssignedIdentities', entry.value), entry => {}))
  }
  properties: empty(environmentId) ? {} : { environmentId: environmentId }
  dependsOn: [inference]
}

var dataRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'c24cf47c-5077-412d-a19c-45202126392c')
resource imagePublisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(operatorObjectId)) {
  name: guid(group.id, operatorObjectId, dataRoleId)
  scope: group
  properties: {
    roleDefinitionId: dataRoleId
    principalType: operatorPrincipalType
    principalId: operatorObjectId
  }
}

output sandboxGroupId string = group.id
output webhookIdentity string = proxy.name
output publisherAssignment string = empty(operatorObjectId) ? '' : imagePublisher!.id

// Grant access on the model account separately. Keep this map for diagnostic reporting.
var names = map(owners, entry => toLower(entry.value))
output foundryPrincipals object = toObject(inference, identity => owners[indexOf(names, toLower(identity.name))].key, identity => identity.properties.principalId)
