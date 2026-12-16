#!/usr/bin/env bash
# The sandbox exec connection can end before an image pull finishes. Only
# one process owns the setup, even if the startup request is retried.
set -euo pipefail
cd /opt/acawss
mkdir .launching 2>/dev/null || exit 0
trap 'rc=$?; echo "$rc" > .launching/status.tmp; mv .launching/status.tmp .launching/status' EXIT
image=mcr.microsoft.com/devcontainers/dotnet:2-10.0-noble
docker pull "$image" >/tmp/acawss-pull.log
docker run -d --pull=never --name acawss-dotnet --security-opt=no-new-privileges \
  --mount type=bind,src=/opt/acawss,dst=/opt/acawss,readonly \
  --mount type=bind,src=/opt/acawss/sample,dst=/workspace,readonly \
  -w /workspace -p 8080:8080 --user root "$image" sleep 3600
docker cp /usr/local/share/ca-certificates/adc-proxy-ca.crt acawss-dotnet:/tmp/aca.crt
docker exec acawss-dotnet bash /opt/acawss/prepare-container.sh
docker exec acawss-dotnet /usr/sbin/sshd -t -f /opt/acawss/sshd_config
docker exec acawss-dotnet readlink /proc/self/ns/mnt; readlink /proc/self/ns/mnt
