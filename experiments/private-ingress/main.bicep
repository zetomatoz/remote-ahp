// Use unused resource names in an approved group. The environment never enables public access.
// Existing network mode leaves subnet policies, DNS zones and VNet links with their owner.
param location string = resourceGroup().location
param prefix string = 'acawss'
@description('Existing private endpoint subnet ID and linked ACA private DNS zone ID, or leave both empty.')
param existingSubnetId string = ''
param existingDnsZoneId string = ''
param networkPrefix string = '10.203.0.0/16'
param endpointPrefix string = '10.203.1.0/27'
param probePrefix string = '10.203.2.0/27'
@description('Only enable after the endpoint is approved and the environment reports Disabled.')
param linkSandbox bool = false
@description('Optional operator object ID. Leave blank for existing data-plane access.')
param operatorObjectId string = ''

var byo = !empty(existingSubnetId)
var suffix = uniqueString(resourceGroup().id)
var envName = '${prefix}-env-${suffix}'
var zoneName = 'privatelink.${location}.azurecontainerapps.io'
var groupName = '${prefix}-sg-${suffix}'

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = if (!byo) {
  name: '${prefix}-vnet'
  location: location
  properties: {
    addressSpace: { addressPrefixes: [networkPrefix] }
    subnets: [
      {
        name: 'endpoint'
        properties: {
          addressPrefix: endpointPrefix
          privateEndpointNetworkPolicies: 'Disabled'
          defaultOutboundAccess: false
        }
      }
      {
        name: 'probe'
        properties: {
          addressPrefix: probePrefix
          defaultOutboundAccess: false
          delegations: [
            {
              name: 'probe-containers'
              properties: { serviceName: 'Microsoft.ContainerInstance/containerGroups' }
            }
          ]
        }
      }
    ]
  }
}

resource zone 'Microsoft.Network/privateDnsZones@2024-06-01' = if (!byo) {
  name: zoneName
  location: 'global'
}

resource dnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = if (!byo) {
  parent: zone
  name: '${prefix}-dns'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: network!.id }
  }
}

resource env 'Microsoft.App/managedEnvironments@2026-07-01' = {
  name: envName
  location: location
  properties: {
    environmentMode: 'Express'
    publicNetworkAccess: 'Disabled'
  }
}

resource pe 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: '${prefix}-pe'
  location: location
  properties: {
    subnet: { id: byo ? existingSubnetId : '${network!.id}/subnets/endpoint' }
    privateLinkServiceConnections: [
      {
        name: '${prefix}-to-env'
        properties: {
          privateLinkServiceId: env.id
          groupIds: ['managedEnvironments']
        }
      }
    ]
  }
}

resource records 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  name: 'default'
  parent: pe
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'aca'
        properties: { privateDnsZoneId: byo ? existingDnsZoneId : zone!.id }
      }
    ]
  }
}

resource group 'Microsoft.App/sandboxGroups@2026-07-01' = if (linkSandbox) {
  name: groupName
  location: location
  properties: { environmentId: env.id }
  dependsOn: [
    records
    dnsLink
  ]
}

var roleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions','c24cf47c-5077-412d-a19c-45202126392c')
resource operator 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (linkSandbox && !empty(operatorObjectId)) {
  scope: group
  name: guid(group!.id, operatorObjectId, roleId)
  properties: {
    principalId: operatorObjectId
    roleDefinitionId: roleId
    principalType: 'User'
  }
}

output environmentId string = env.id
output endpointName string = pe.name
output sandboxGroup string = groupName
output probeSubnetId string = byo ? '' : '${network!.id}/subnets/probe'
