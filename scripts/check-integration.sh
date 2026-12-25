#!/usr/bin/env bash
# Requires the compiled core, provisioning library and demo operator.
set -euo pipefail
cd "$(dirname "$0")/.."
demos/vscode-aca/node_modules/.bin/tsc --strict --noEmit --target ES2022 --module NodeNext \
  --typeRoots demos/vscode-aca/node_modules/@types --types node --allowImportingTsExtensions \
  scripts/coverage-report.mts tests/*.test.mts infra/enterprise/*.mts infra/enterprise/image/*.mts
node --test tests/*.test.mts infra/enterprise/*.test.mts
node infra/enterprise/preflight.mts --offline infra/enterprise/example.json
npm --prefix demos/dotnet test
bash -n demos/dotnet/run
bash -n demos/vscode-aca/run
for file in packages/aca-provisioning/assets/*.sh infra/enterprise/image/*.sh; do bash -n "$file"; done
bash tests/demo-fixture.sh
