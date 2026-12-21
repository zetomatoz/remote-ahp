#!/usr/bin/env bash
set -euo pipefail
build=${COVERAGE_BUILD:?Run scripts/coverage.sh}
cp "$build/integration/remote-ahp.dll" "$build/unit/"
cp "$build/integration/Controller.dll" "$build/controller/"
export REMOTE_AHP_EXE="$build/integration/remote-ahp"
export REMOTE_AHP_BROKER=0
"$build/unit/RemoteAHP.UnitTests"
"$build/integration/RemoteAHP.IntegrationTests"
bash tests/trial-cleanup.sh "$build/controller/trial"
ulimit -c 0
python3 tests/standalone-tools.py "$REMOTE_AHP_EXE" "$build/relay/relay.dll"
