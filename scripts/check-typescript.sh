#!/usr/bin/env bash
# Run locally after scripts/install.sh and in the Desktop clients workflow.
set -euo pipefail
cd "$(dirname "$0")/.."

tsc=extensions/vscode/node_modules/.bin/tsc
node_options=(--noEmit --target ES2024 --module NodeNext --allowImportingTsExtensions
  --typeRoots extensions/vscode/node_modules/@types --types node --erasableSyntaxOnly)
"$tsc" "${node_options[@]}" --strict scripts/check-sources.mts extensions/vscode/*.cts docs/interactive/export.mts \
  demos/apim-isolation/{client,fixture-source,git-server,hook-server}.mts demos/apim-isolation/obo*.mts demos/shared/fixture/*.mts
# CommonJS harnesses dynamically replace VS Code, CLI and WebSocket methods.
"$tsc" "${node_options[@]}" --noImplicitThis --useUnknownInCatchVariables \
  extensions/vscode/test/*.cts packages/remote-ahp/test/*.cts demos/apim-isolation/editor.cts
"$tsc" --strict --noEmit --target ES2024 --module none --erasableSyntaxOnly docs/interactive/*.ts
node docs/interactive/export.mts
for file in docs/interactive/dist/*.js; do node --check "$file"; done
(
  cd infra/openshell
  ../../extensions/vscode/node_modules/.bin/tsc --strict --noEmit --target ES2024 --module NodeNext \
    --allowImportingTsExtensions --erasableSyntaxOnly *.mts azure/*.mts kata/*.mts native/*.mts otel/*.mts
)
