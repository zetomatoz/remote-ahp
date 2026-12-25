#!/bin/bash
set -euo pipefail
cd /run/ahp-activation
kill -0 "$(cat supervisor)"
kill -0 "$(cat listener)"
if grep -qx ready gate; then
    echo ready
else
    echo starting
fi
