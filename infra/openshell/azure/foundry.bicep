// The existing account can be in a different resource group from the cluster.
param account string
param principalId string

resource foundry 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: account
}

// Cognitive Services OpenAI User
var role = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd')
resource grant 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(foundry.id, role, principalId)
  scope: foundry
  properties: {
    principalType: 'ServicePrincipal'
    principalId: principalId
    roleDefinitionId: role
  }
}
output grantId string = grant.id
