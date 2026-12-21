#!/bin/bash
# Reproduce the standalone workspace staged by demos/vscode-aca/setup.sh without provisioning Azure.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp Directory.Packages.props demos/shared/fixture/{AccessTests.cs,Sample.csproj} "$work/"
cd "$work"
dotnet build -v:q
result=0
REMOTE_AHP_DEMO=1 dotnet run --no-build -- --treenode-filter '/*/*/*/AnonymousGet' > run.log 2>&1 || result=$?
if [[ $result != 2 ]] || ! grep -q 'AccessTests.AnonymousGet' run.log ||
    ! grep -q 'Expected to be 401' run.log || ! grep -q 'but found 200' run.log ||
    ! grep -Eq 'total: +1$' run.log; then
    cat run.log
    exit 1
fi
echo 'PASS isolated TUnit demo reproduced AnonymousGet (expected 401, actual 200, exit 2)'
