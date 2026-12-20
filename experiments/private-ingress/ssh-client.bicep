// One-shot diagnostic client. The subnet, DNS link and identity must already exist.
@minLength(12)
@maxLength(12)
param runId string
param hostKey string
param host string
param endpointIp string
param identityClientId string
param userAssignedIdentityId string
param subnetId string
param location string = resourceGroup().location

// The script becomes visible in the deployment template. Keep all credentials out.
var ingress = loadFileAsBase64('../../aca_tunnel/ingress.py')
var proxy = loadFileAsBase64('../../aca_tunnel/providers/wstunnel.py')
var client = loadFileAsBase64('ssh_client.py')
var source = loadFileAsBase64('probe.py')

resource probe 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: 'acawss-ssh-${runId}'
  tags: { acawssRun: runId }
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
          image: 'mcr.microsoft.com/devcontainers/python:1-3.12-bookworm'
          command: [
            'python3'
            '-c'
            'import base64,os,sys,pathlib; pathlib.Path("/tmp/probe.py").write_bytes(base64.b64decode("${source}")); pathlib.Path("/tmp/aca_tunnel").mkdir(exist_ok=True); pathlib.Path("/tmp/aca_tunnel/ingress.py").write_bytes(base64.b64decode("${ingress}")); pathlib.Path("/tmp/ssh_proxy.py").write_bytes(base64.b64decode("${proxy}")); pathlib.Path("/tmp/ssh_client.py").write_bytes(base64.b64decode("${client}")); os.execv(sys.executable,[sys.executable,"-u","/tmp/ssh_client.py",*sys.argv[1:]])'
            '--host-key'
            hostKey
            '--host'
            host
            '--ip'
            endpointIp
            '--identity'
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
