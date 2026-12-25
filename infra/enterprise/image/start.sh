#!/bin/bash
# Input is only the SHA-256 verifier. Generate the inner credential after cloning the disk.
set -euo pipefail
umask 077
ulimit -c 0
test -f /run/ahp-checkout/ready
verifier=$(cat)
[[ "$verifier" =~ ^[0-9a-f]{64}$ ]] || exit 1
fingerprint=$(printf '%s' "$verifier" | sha256sum)
state=/run/ahp-activation
if ! mkdir -m 700 "$state" 2>/dev/null; then
    # A lost HTTP response must never replace a live workspace's key.
    [[ $(cat "$state/fingerprint") == "$fingerprint" ]] || exit 1
    exec /opt/ahp/status
fi
printf '%s' "$fingerprint" > "$state/fingerprint"
internal=$(/opt/ahp/node -p 'require("node:crypto").randomBytes(32).toString("hex")')
cd /workspace
printf '%s' "$internal" | nohup setpriv --reuid=acadev --regid=acadev --clear-groups --no-new-privs \
    env -i HOME=/home/acadev USER=acadev LOGNAME=acadev SHELL=/bin/bash LANG=C.UTF-8 \
    PATH=/opt/ahp:/usr/local/share/dotnet:/usr/local/bin:/usr/bin:/bin DOTNET_ROOT=/usr/local/share/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/adc-proxy-ca.crt \
    GIT_TERMINAL_PROMPT=0 GIT_SSL_CAINFO=/usr/local/share/ca-certificates/adc-proxy-ca.crt \
    bash -ec 'cat | "$HOME"/.vscode/code-* agent host --new-instance --foreground \
      --host 127.0.0.1 --port 18080 --connection-token-file /dev/stdin \
      --user-data-dir "$HOME/.ahp-profile" --idle-timeout 3600' >/dev/null 2>&1 &
echo $! > "$state/supervisor"
cd /
printf '%s\n%s\n' "$verifier" "$internal" | nohup setpriv --reuid=nobody --regid=nogroup --clear-groups \
    --no-new-privs env -i PATH=/usr/bin:/bin /opt/ahp/node /opt/ahp/ingress.mjs --serve \
    > "$state/gate" 2>/dev/null &
echo $! > "$state/listener"
unset internal verifier
echo starting
