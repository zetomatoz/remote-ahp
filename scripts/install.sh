#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for package in infra/openshell packages/remote-ahp packages/sandboxes packages/aca-provisioning extensions/vscode demos/vscode-aca demos/dotnet; do
  npm --prefix "$package" ci --ignore-scripts
done
