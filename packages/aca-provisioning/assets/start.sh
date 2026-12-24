#!/bin/bash
# The client credential never enters Docker. Only its SHA-256 verifier was uploaded.
set -euo pipefail
umask 077
ulimit -c 0
user=$(node -p 'require("./runtime.json").user')
folder=$(node -p 'require("./runtime.json").projectFolder')
echo gate-runtime > step
install -m 0444 ingress.mjs /opt/remote-ahp-ingress.mjs
(cd / && setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs node --check /opt/remote-ahp-ingress.mjs)
echo inner > step
internal=$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')
verifier=$(cat host.sha256)
[[ "$verifier" =~ ^[0-9a-f]{64}$ && "$internal" =~ ^[0-9a-f]{64}$ ]]
rm -f host.sha256
# Give the VS Code supervisor a separate process-local credential through stdin.
# The CLI banner can contain that value. Discard it and probe the socket instead.
printf '%s' "$internal" | nohup docker exec -i -u "$user" -e HOME="/home/$user" -e NODE_EXTRA_CA_CERTS=/tmp/aca.crt \
    -w "$folder" ahp-workspace bash -ec '
    umask 077
    cat | "$HOME"/.vscode/code-* agent host --new-instance --foreground \
      --host 0.0.0.0 --port 8080 --connection-token-file /dev/stdin \
      --user-data-dir /run/remote-ahp/profile --idle-timeout 1200' >/dev/null 2>&1 &
supervisor=$!
# No Docker group, workspace mount or shell access for the listener.
printf '%s\n%s\n' "$verifier" "$internal" | (cd / && exec nohup setpriv --reuid=nobody --regid=nogroup \
    --clear-groups --no-new-privs node /opt/remote-ahp-ingress.mjs --serve) > ingress.status 2>/dev/null &
listener=$!
unset internal verifier
for retry in {1..60}; do
    echo inner > step
    kill -0 "$supervisor"
    echo listener > step
    kill -0 "$listener"
    echo probe > step
    if grep -qx 'ready' ingress.status; then
        echo "Agent Host ready"
        exit 0
    fi
    sleep 1
done
exit 1
