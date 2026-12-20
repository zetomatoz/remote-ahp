// Temporary VNet relay with no inbound port, Azure identity or Agent Host token.
param runId string
param location string
param subnetId string
param host string
param ip string
param bundle string
resource client 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: 'acawss-pair-${runId}'
  tags: { acawssRun: runId }
  location: location
  properties: {
    osType: 'Linux'
    restartPolicy: 'Never'
    subnetIds: [ { id: subnetId } ]
    dnsConfig: { nameServers: [ '168.63.129.16' ] }
    containers: [
      {
        name: 'probe'
        properties: {
          image: 'mcr.microsoft.com/dotnet/runtime:10.0'
          environmentVariables: [
            { name: 'HOST', value: host }
            { name: 'IP', value: ip }
            { name: 'BUNDLE', value: bundle }
          ]
          command: [
            '/bin/bash'
            '-ec'
            '''
umask 077
mkdir /tmp/agent
cd /tmp/agent
echo "$BUNDLE" | base64 -d | tar xz
printf '%s\n' '#!/bin/bash' 'set -e' 'stty raw -echo' 'exec dotnet /tmp/agent/relay.dll 3<&0 4>&1 </dev/null >/dev/null' >/tmp/connect
chmod 700 /tmp/connect
echo READY
sleep 1800
'''
          ]
          resources: { requests: { cpu: 1, memoryInGB: 1 } }
        }
      }
    ]
  }
}
