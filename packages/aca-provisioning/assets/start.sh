#!/bin/bash
# The provisioning library restricts egress before starting the agent.
set -euo pipefail
docker cp host.key ahp-workspace:/home/acadev/host.key
rm host.key
docker exec ahp-workspace sh -ec '
  chown acadev:acadev /home/acadev/host.key
  chmod 600 /home/acadev/host.key'
docker exec -d -u acadev -e HOME=/home/acadev -e NODE_EXTRA_CA_CERTS=/tmp/aca.crt \
  -w /workspace ahp-workspace bash -ec '
  umask 077
  mkdir -p "$HOME/.vscode/cli"
  ln -s "$HOME/.vscode-server/cli/servers" "$HOME/.vscode/cli/servers"
  exec "$HOME"/.vscode-server/code-* agent host --new-instance --foreground \
    --host 0.0.0.0 --port 8080 --connection-token-file "$HOME/host.key" \
    --idle-timeout 1200 > "$HOME/host.log" 2>&1'
# This log includes the credential. Never print it.
for retry in {1..40}; do
  if docker exec ahp-workspace grep -q 'ws://' /home/acadev/host.log; then
    echo "Agent Host ready"
    exit 0
  fi
  sleep 1
done
exit 1
