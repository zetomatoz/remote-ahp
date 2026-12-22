#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for package in packages/remote-ahp extensions/vscode packages/aca-provisioning demos/vscode-aca; do
  npm --prefix "$package" ci --ignore-scripts
done
