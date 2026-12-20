// Disposable VNet client. Only the host credential is secret. Code and coordinates are public metadata.
param runId string
param location string
param subnetId string
param userAssignedIdentityId string
param bundle array
param options string
@secure()
param connectionKey string

resource client 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: 'acawss-pair-${runId}'
  tags: { acawssRun: runId }
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${userAssignedIdentityId}': {} }
  }
  properties: {
    osType: 'Linux'
    restartPolicy: 'Never'
    subnetIds: [ { id: subnetId } ]
    dnsConfig: { nameServers: [ '168.63.129.16' ] }
    containers: [
      {
        name: 'probe'
        properties: {
          image: 'mcr.microsoft.com/devcontainers/python:1-3.12-bookworm'
          environmentVariables: [
            { name: 'AHP_KEY', secureValue: connectionKey }
          ]
          command: concat(['python3', '-I', '-u', '-c', loadTextContent('bootstrap.py'), options], bundle)
          resources: { requests: { cpu: 1, memoryInGB: 1 } }
        }
      }
    ]
  }
}
