#!/usr/bin/env bash
# Offline checks after installing the locked dependencies with scripts/install.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/check-sources.mts
npm --prefix packages/remote-ahp test
npm --prefix packages/sandboxes test
npm --prefix extensions/vscode test
npm --prefix packages/aca-provisioning test
npm --prefix demos/vscode-aca test
bash scripts/check-integration.sh
mkdir -p dist
(cd packages/remote-ahp && npm pack --pack-destination ../../dist --silent)
bash scripts/pack-providers.sh
npm --prefix extensions/vscode run package
npm --prefix extensions/vscode run test:vsix
