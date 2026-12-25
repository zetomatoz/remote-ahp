// Optional. Provision a dedicated public gateway. For an existing gateway deploy main.bicep directly.
@minLength(1)
param apimName string
param location string = resourceGroup().location
@minLength(1)
param publisherName string
@minLength(1)
param publisherEmail string

resource gateway 'Microsoft.ApiManagement/service@2024-05-01' = {
  name: apimName
  location: location
  identity: { type: 'SystemAssigned' }
  sku: { name: 'Consumption', capacity: 0 }
  properties: {
    publisherName: publisherName
    publisherEmail: publisherEmail
  }
}

output principalId string = gateway.identity.principalId
output credentialManagerRedirectUri string = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/${gateway.name}'
