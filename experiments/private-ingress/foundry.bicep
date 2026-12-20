// Dedicated experiment only. Use fresh zones, subnet and account names.
param accountName string
param location string = 'eastus2'
param vnetName string = 'acawss-vnet'
param outboundPrefix string = '10.203.4.0/23'
param model string = 'gpt-5-nano'
param version string = '2025-08-07'
param capacity int = 60
var tag = { acaTaskTrial: accountName }
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' existing = { name: vnetName }
resource subnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' = {
  parent: vnet
  name: accountName
  properties: {
    addressPrefix: outboundPrefix
    defaultOutboundAccess: false
    delegations: [
      { name: 'sandbox', properties: { serviceName: 'Microsoft.App/environments' } }
    ]
  }
}
resource account 'Microsoft.CognitiveServices/accounts@2025-06-01' = {
  name: accountName
  location: location
  tags: tag
  kind: 'AIServices'
  sku: { name: 'S0' }
  identity: { type: 'SystemAssigned' }
  properties: {
    allowProjectManagement: true
    customSubDomainName: accountName
    disableLocalAuth: true
    publicNetworkAccess: 'Disabled'
  }
}
resource project 'Microsoft.CognitiveServices/accounts/projects@2025-06-01' = {
  parent: account
  name: 'agent-test'
  location: location
  identity: { type: 'SystemAssigned' }
  properties: { displayName: 'Temporary agent test' }
}
resource deployment 'Microsoft.CognitiveServices/accounts/deployments@2025-06-01' = {
  parent: account
  name: model
  sku: { name: 'GlobalStandard', capacity: capacity }
  properties: { model: { format: 'OpenAI', name: model, version: version } }
  dependsOn: [project]
}
resource pe 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: accountName
  location: location
  tags: tag
  properties: {
    subnet: { id: '${vnet.id}/subnets/endpoint' }
    privateLinkServiceConnections: [
      {
        name: 'model'
        properties: { privateLinkServiceId: account.id, groupIds: ['account'] }
      }
    ]
  }
  dependsOn: [subnet]
}
var suffixes = ['openai.azure.com', 'services.ai.azure.com', 'cognitiveservices.azure.com']
resource zones 'Microsoft.Network/privateDnsZones@2024-06-01' = [for suffix in suffixes: {
  name: 'privatelink.${suffix}'
  location: 'global'
  tags: tag
}]
resource links 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = [for (s, i) in suffixes: {
  parent: zones[i]
  name: accountName
  location: 'global'
  properties: { registrationEnabled: false, virtualNetwork: { id: vnet.id } }
}]
resource records 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: pe
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [for (s, i) in suffixes: {
      name: replace(s, '.', '-')
      properties: { privateDnsZoneId: zones[i].id }
    }]
  }
}
output subnetId string = subnet.id
output accountId string = account.id
output projectId string = project.id
