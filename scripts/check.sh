#!/usr/bin/env bash
# Offline checks after installing the locked dependencies with scripts/install.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
npm --prefix packages/remote-ahp test
npm --prefix extensions/vscode test
npm --prefix packages/aca-provisioning test
npm --prefix demos/vscode-aca test
bash scripts/check-integration.sh
mkdir -p dist
(cd packages/remote-ahp && npm pack --pack-destination ../../dist --silent)
(cd packages/aca-provisioning && npm pack --pack-destination ../../dist --silent)
npm --prefix extensions/vscode run package
npm --prefix extensions/vscode run test:vsix
