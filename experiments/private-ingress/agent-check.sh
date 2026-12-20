#!/usr/bin/env bash
# One authenticated, loopback-only Agent Host in the disposable developer child.
set -euo pipefail
umask 077
[[ "$#" == 1 && "$1" =~ ^[a-z][a-z0-9]{2,40}$ && "$(id -un)" == acadev && -e /.dockerenv ]]
export NODE_EXTRA_CA_CERTS=/tmp/aca.crt
cli=("$HOME"/.vscode-server/code-*)
server=("$HOME"/.vscode-server/cli/servers/Stable-*/server)
node="$server/node"
[[ -x "$cli" && -x "$node" ]]
stage=$(mktemp -d)
cd "$stage"
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -f -- trial-token host.log
}
pid=
trap cleanup EXIT
openssl rand -hex 32 >trial-token
# Use the pinned server when the CLI looks in its separate default download cache.
mkdir -p "$HOME/.vscode/cli"
if [[ ! -e "$HOME/.vscode/cli/servers" ]]; then
  ln -s "$HOME/.vscode-server/cli/servers" "$HOME/.vscode/cli/servers"
fi
"$cli" agent host --new-instance --foreground --host 127.0.0.1 \
  --connection-token-file "$stage/trial-token" --idle-timeout 180 >host.log 2>&1 &
pid=$!
for _ in {1..100}; do
  grep -q 'ws://localhost:' host.log && break
  sleep 0.2
done
"$node" /opt/acawss/agent-check.cjs "$1"
