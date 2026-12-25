#!/bin/bash
set -euo pipefail
umask 077
cd /run/ahp-checkout
repo=$(cat repository)
cd /
setpriv --reuid=acadev --regid=acadev --clear-groups --no-new-privs env -i \
    HOME=/home/acadev USER=acadev LANG=C.UTF-8 PATH=/usr/bin:/bin \
    GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=https GIT_LFS_SKIP_SMUDGE=1 \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    GIT_SSL_CAINFO=/usr/local/share/ca-certificates/adc-proxy-ca.crt \
    timeout 840 bash -seu -- "$repo" <<'CLONE'
# ACA can acknowledge a new policy before all requests use it. Retry only
# while Git has left the workspace empty. Never delete or reuse a checkout.
for attempt in 1 2 3; do
    sleep 6
    test -d /workspace
    files=$(ls -A /workspace)
    test -z "$files"
    if git -c core.hooksPath=/dev/null -c http.followRedirects=false -c credential.helper= \
        clone --quiet --config core.hooksPath=/dev/null --config http.followRedirects=false \
        --config credential.helper= --config credential.interactive=false -- "$1" /workspace; then
        break
    fi
    test "$attempt" -lt 3
done
cd /workspace
test "$(git config --local --get-all remote.origin.url)" = "$1"
test "$(git remote get-url --push --all origin)" = "$1"
git rev-parse --verify HEAD >/dev/null
CLONE
touch /run/ahp-checkout/ready
