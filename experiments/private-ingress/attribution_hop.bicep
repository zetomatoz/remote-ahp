// No exposed ports, no Azure identity and no application credentials.
// The only executable used by mac_proxy forwards TLS to one private IP and port.
param location string = 'eastus2'
@minLength(12)
@maxLength(12)
param runId string
param subnetId string
param accountName string
param endpointIp string

resource probe 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: 'acawss-pair-${runId}'
  location: location
  tags: { acawssRun: runId, purpose: 'foundry-usage-tls' }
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
          command: [
            'python3'
            '-I'
            '-c'
            'import os,pathlib,sys,time,base64,json; os.umask(0o077); pathlib.Path("/tmp/usage-destination.json").open("x").write(json.dumps([os.environ["ACCOUNT_NAME"],os.environ["PRIVATE_IP"]])); p=pathlib.Path("/tmp/aca-usage"); p.open("xb").write(base64.b64decode(sys.argv[1])); p.chmod(0o500); print("Ready for TLS",flush=True); time.sleep(2700)'
            loadFileAsBase64('attribution_hop.py')
          ]
          environmentVariables: [
            { name: 'ACCOUNT_NAME', value: accountName }
            { name: 'PRIVATE_IP', value: endpointIp }
          ]
          resources: { requests: { cpu: 1, memoryInGB: 1 } }
        }
      }
    ]
  }
}
