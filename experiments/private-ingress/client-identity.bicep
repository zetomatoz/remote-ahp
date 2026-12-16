// For an ephemeral probe inside the new VNet. No Azure role assignments.
param location string = resourceGroup().location
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'acawss-probe'
  location: location
}
output identityId string = identity.id
output clientId string = identity.properties.clientId
output principalId string = identity.properties.principalId
