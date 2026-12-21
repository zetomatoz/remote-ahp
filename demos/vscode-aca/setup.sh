#!/bin/bash
# Run only in a fresh azure-dev sandbox, before exposing the authenticated port.
set -euo pipefail
image=mcr.microsoft.com/devcontainers/dotnet@sha256:86b40dd4bb6d4b58e9cee1f997203ca084e8447aa5a29df50c70c7bf9f1ffcc9
docker pull "$image" >/dev/null
docker run --name acawss-dotnet -d --pull=never --security-opt=no-new-privileges \
  -e REMOTE_AHP_DEMO=1 -w / -p 8080:8080 --user root "$image" sleep 3600
docker cp /usr/local/share/ca-certificates/adc-proxy-ca.crt acawss-dotnet:/tmp/aca.crt
docker exec acawss-dotnet sh -ec '
  install -m644 /tmp/aca.crt /usr/local/share/ca-certificates/adc-proxy-ca.crt
  update-ca-certificates >/dev/null
  useradd -m -U -s /bin/bash -p "*" acadev
  install -d -m700 -o acadev -g acadev /workspace'
bash stage-host.sh
docker cp AccessTests.cs acawss-dotnet:/workspace/
docker cp Directory.Packages.props acawss-dotnet:/workspace/
docker cp Sample.csproj acawss-dotnet:/workspace/
docker exec acawss-dotnet chown -R acadev:acadev /workspace
docker exec -u acadev -e HOME=/home/acadev -e DOTNET_CLI_TELEMETRY_OPTOUT=1 \
  -w /workspace acawss-dotnet bash -ec 'git init -q; dotnet restore -v:q; dotnet build --no-restore -v:q'
