#!/bin/bash
# Only run in a fresh azure-dev sandbox, before publishing the Entra-protected port.
set -euo pipefail
image=mcr.microsoft.com/devcontainers/base@sha256:dca96aa414e65c927502c2c6164674d8ea1dfda8ee2c47f83b6315416869b1be
docker pull "$image" >/dev/null
docker run --name ahp-workspace -d --pull=never --security-opt=no-new-privileges \
  -w / -p 8080:8080 --user root "$image" sleep 3600
docker cp /usr/local/share/ca-certificates/adc-proxy-ca.crt ahp-workspace:/tmp/aca.crt
docker exec ahp-workspace sh -ec '
  install -m644 /tmp/aca.crt /usr/local/share/ca-certificates/adc-proxy-ca.crt
  update-ca-certificates >/dev/null
  useradd -m -U -s /bin/bash -p "*" acadev
  install -d -m700 -o acadev -g acadev /workspace'
bash stage-host.sh
docker cp files/. ahp-workspace:/workspace/
docker exec ahp-workspace bash -ec '
  chown -R acadev:acadev /workspace
  ln -s /home/acadev/.vscode-server/cli/servers/Stable-*/server/node /usr/local/bin/node'
docker exec -u acadev -e HOME=/home/acadev -w /workspace ahp-workspace git init -q
