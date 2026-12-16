// Incremental restore only. All network dependencies belong to acawss-network.
param runId string = 'manual'
param location string
param environmentId string

resource subnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' existing = {
  name: 'acawss-vnet/endpoint'
}

resource zone 'Microsoft.Network/privateDnsZones@2024-06-01' existing = {
  name: 'privatelink.${location}.azurecontainerapps.io'
}

resource endpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'acawss-pe'
  location: location
  tags: { acawssRun: runId }
  properties: {
    subnet: { id: subnet.id }
    privateLinkServiceConnections: [
      {
        name: 'acawss-to-env'
        properties: {
          privateLinkServiceId: environmentId
          groupIds: ['managedEnvironments']
        }
      }
    ]
  }
}

resource records 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: endpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'aca'
        properties: { privateDnsZoneId: zone.id }
      }
    ]
  }
}
