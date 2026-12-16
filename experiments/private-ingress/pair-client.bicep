// Temporary, private validation client. Payload is reviewed Python source and public coordinates only.
param location string
@minLength(12)
@maxLength(12)
param runId string
param subnetId string
param userAssignedIdentityId string
param source string
param options string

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
          command: [
            'python3'
            '-I'
            '-c'
            'import base64,json,zlib,os,sys,tempfile,pathlib; os.umask(0o077); os.chdir(tempfile.mkdtemp()); P=pathlib.Path; files=json.loads(zlib.decompress(base64.b64decode(sys.argv[1]))); [(P(n).parent.mkdir(parents=True,exist_ok=True), P(n).write_text(s)) for n,s in files.items() if not P(n).is_absolute() and ".." not in P(n).parts]; os.execv(sys.executable,[sys.executable,"-u","pair_client.py",sys.argv[2]])'
            source
            options
          ]
          resources: { requests: { cpu: 1, memoryInGB: 1 } }
        }
      }
    ]
  }
}
