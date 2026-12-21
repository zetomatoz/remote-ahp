#!/usr/bin/env bash
# Run from the repository root on Linux or macOS with .NET 10 and Python 3.
set -euo pipefail
out="$PWD/TestResults/coverage"
mkdir -p "$out"
rm -f "$out/coverage.json" "$out/coverage.cobertura.xml" "$out/index.html" "$out/production.html" "$out/demo.html"
work=$(mktemp -d)
export COVERAGE_BUILD="$work"
trap 'rm -rf "$work"' EXIT
version=$(dotnet msbuild tests/RemoteAHP.UnitTests -getProperty:CoverletConsoleVersion)
dotnet tool install --tool-path "$work/tools" coverlet.console --version "$version"
dotnet build tests/RemoteAHP.IntegrationTests -o "$work/integration"
dotnet build tests/RemoteAHP.UnitTests -o "$work/unit"
dotnet build demos/vscode-aca/demo.cs -o "$work/controller"
dotnet build demos/shared/aca/private-networking/relay.cs -o "$work/relay"

# Instrument one copy of each assembly. All test processes use those same counters.
result=0
"$work/tools/coverlet" "$work/integration/RemoteAHP.IntegrationTests.dll" \
    --include-directory "$work/controller" --include-directory "$work/relay" \
    --include '[remote-ahp]*' --include '[Controller]*' --include '[RemoteAHP.Demo]*' \
    --include '[demo]*' --include '[relay]*' \
    --target /bin/bash --targetargs "tests/coverage-suite.sh" \
    --format json --format cobertura --output "$out/coverage" || result=$?
test -f "$out/coverage.json"
# CI checks each scope separately. Still publish diagnostics if the suite failed.
if [[ ${1:-} != --collect-only || $result != 0 ]]; then
    python3 scripts/coverage-report.py "$out"
fi
exit "$result"
