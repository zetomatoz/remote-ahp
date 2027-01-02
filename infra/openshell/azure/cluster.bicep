// One platform node and one isolated node for Kata guests.
@minLength(6)
@maxLength(12)
param suffix string
param version string = '1.36'
param location string = resourceGroup().location
param vmSize string = 'Standard_D4ads_v6'
param foundryGroup string
param foundryAccount string
param operatorId string
var pools = [
  { name: 'system', size: vmSize }
  { name: 'kata', size: vmSize }
]
resource aks 'Microsoft.ContainerService/managedClusters@2026-01-01' = {
  name: 'ahp-${suffix}'
  location: location
  sku: { name: 'Base', tier: 'Free' }
  identity: { type: 'SystemAssigned' }
  properties: {
    dnsPrefix: 'ahp-${suffix}'
    kubernetesVersion: version
    enableRBAC: true
    disableLocalAccounts: true
    aadProfile: {
      managed: true
      enableAzureRBAC: true
      tenantID: tenant().tenantId
    }
    oidcIssuerProfile: { enabled: true }
    securityProfile: { workloadIdentity: { enabled: true } }
    networkProfile: {
      networkPlugin: 'azure'
      networkPluginMode: 'overlay'
      networkDataplane: 'cilium'
      networkPolicy: 'cilium'
      outboundType: 'loadBalancer'
      loadBalancerSku: 'standard'
      podCidr: '10.244.0.0/16'
      serviceCidr: '10.96.0.0/16'
      dnsServiceIP: '10.96.0.10'
    }
    agentPoolProfiles: [for (pool,i) in pools: {
      name: pool.name
      mode: i == 0 ? 'System' : 'User'
      count: 1
      type: 'VirtualMachineScaleSets'
      vmSize: pool.size
      osType: 'Linux'
      osSKU: i == 0 ? 'AzureLinux' : 'Ubuntu2404'
      osDiskSizeGB: 64
      osDiskType: 'Managed'
      maxPods: 30
      enableAutoScaling: false
      securityProfile: { sshAccess: 'Disabled' }
      nodeLabels: i == 0 ? {} : { 'remote-ahp.io/runtime-candidate': 'kata-self-managed' }
      nodeTaints: i == 0 ? [] : ['remote-ahp.io/kata=isolated:NoSchedule']
    }]
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2025-11-01' = {
  name: 'ahp${suffix}'
  location: location
  sku: { name: 'Basic' }
  properties: {
    adminUserEnabled: false
    anonymousPullEnabled: false
    publicNetworkAccess: 'Enabled'
    roleAssignmentMode: 'LegacyRegistryPermissions'
  }
}

resource operatorGrant 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(aks.id,operatorId,'operator')
  scope: aks
  properties: {
    principalId: operatorId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions','b1ff04bb-8a4e-4dc4-8eb5-8693973ce19b')
  }
}
resource pull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id,aks.id,'pull')
  scope: registry
  properties: {
    principalId: aks.properties.identityProfile.kubeletidentity.objectId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions','7f951dda-4ed3-4680-a7ca-43fe172d538d')
  }
}
resource inference 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'inference-${suffix}'
  location: location
}
resource federated 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: inference
  name: 'provisioner'
  properties: {
    audiences: ['api://AzureADTokenExchange']
    issuer: aks.properties.oidcIssuerProfile.issuerURL
    subject: 'system:serviceaccount:ahp-fleet:provisioner'
  }
}

module grant './foundry.bicep' = {
  scope: resourceGroup(foundryGroup)
  name: 'ahp-${suffix}-inference'
  params: {
    account: foundryAccount
    principalId: inference.properties.principalId
  }
}

output cluster string = aks.name
output registry string = registry.name
output issuer string = aks.properties.oidcIssuerProfile.issuerURL
output host string = '${aks.name}.${location}.cloudapp.azure.com'
output inferenceClient string = inference.properties.clientId
output inferencePrincipal string = inference.properties.principalId
output grantId string = grant.outputs.grantId
output managedGroup string = aks.properties.nodeResourceGroup
