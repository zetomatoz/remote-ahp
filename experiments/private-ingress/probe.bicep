// One-shot diagnostic client. The subnet, DNS link and identity must already exist.
param host string
param endpointIp string
param identityClientId string
param userAssignedIdentityId string
param subnetId string
param location string = resourceGroup().location

// The script becomes visible in the deployment template. Keep all credentials out.
var source = loadFileAsBase64('probe.py')

resource probe 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: 'aca-tunnel-echo-probe'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${userAssignedIdentityId}': {}
    }
  }
  properties: {
    osType: 'Linux'
    restartPolicy: 'Never'
    subnetIds: [
      { id: subnetId }
    ]
    dnsConfig: {
      nameServers: [
        '168.63.129.16'
      ]
    }
    containers: [
      {
        name: 'probe'
        properties: {
          image: 'mcr.microsoft.com/azure-cli:2.94.1-azurelinux3.0-amd64'
          command: [
            'python3'
            '-c'
            'import base64; exec(compile(base64.b64decode("${source}"), "probe.py", "exec"))'
            '--host'
            host
            '--ip'
            endpointIp
            '--identity-client'
            identityClientId
          ]
          resources: {
            requests: {
              cpu: 1
              memoryInGB: 1
            }
          }
        }
      }
    ]
  }
}

output containerGroupName string = probe.name
