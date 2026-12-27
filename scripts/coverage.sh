#!/usr/bin/env bash
# Run after scripts/install.sh. Each LCOV report covers compiled modules only.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/tests/results/coverage"
mkdir -p "$out"
npm --prefix packages/remote-ahp run build
npm --prefix packages/aca-provisioning run build
(cd extensions/vscode && node_modules/.bin/tsc --outDir dist)

# Instrument the compiled modules without counting bundled third-party code.
REMOTE_AHP_SOURCE=1 node --test --experimental-test-coverage \
  --test-coverage-include='packages/remote-ahp/dist/*.js' \
  --test-coverage-include='extensions/vscode/dist/sandboxes/*.js' \
  --test-coverage-include='extensions/vscode/dist/*.js' \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=lcov --test-reporter-destination="$out/production.lcov" \
  packages/remote-ahp/test/*.test.cjs extensions/vscode/test/*.test.cjs
npm --prefix demos/vscode-aca run build
npm --prefix packages/sandboxes run check:tests
npm --prefix packages/aca-provisioning run check:tests
npm --prefix demos/vscode-aca run check:tests
node --test --experimental-test-coverage \
  --test-coverage-include='packages/sandboxes/dist/*.js' \
  --test-coverage-include='packages/aca-provisioning/dist/*.js' \
  --test-coverage-include='demos/vscode-aca/dist/*.js' \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=lcov --test-reporter-destination="$out/demo.lcov" \
  packages/sandboxes/test/*.test.ts packages/aca-provisioning/test/*.test.ts demos/vscode-aca/test/*.test.ts
if [[ ${1:-} != --collect-only ]]; then
  node scripts/coverage-report.mts "$out"
fi
