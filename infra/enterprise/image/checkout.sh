#!/bin/bash
# APIM passes the platform's single configured HTTPS URL. No token crosses this boundary.
set -euo pipefail
umask 077
export LC_ALL=C
state=/run/ahp-checkout
[[ $# == 1 && "$1" != *..* ]] || exit 1
[[ "$1" =~ ^https://dev\.azure\.com/[A-Za-z0-9][A-Za-z0-9_.-]{0,63}/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}/_git/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || exit 1
if mkdir -m 700 "$state" 2>/dev/null; then
    printf '%s' "$1" > "$state/repository"
    # Only the root supervisor can write the result. The clone runs with no privileges.
    nohup /opt/ahp/clone </dev/null >/dev/null 2>&1 &
    echo "$!" > "$state/pid"
    echo starting
elif [[ $(cat "$state/repository") != "$1" ]]; then
    exit 1
elif [[ -f "$state/ready" ]]; then
    echo ready
else
    kill -0 "$(cat "$state/pid")"
    echo starting
fi
