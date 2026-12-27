#!/usr/bin/env bash
# An operator installing only the ACA tarball must not need a sibling checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
(cd packages/sandboxes && npm pack --pack-destination ../../dist --silent)
artifact=$(cd packages/aca-provisioning && npm pack --pack-destination ../../dist --silent)
echo "$artifact"
contents=$(tar -tf "dist/$artifact")
for file in package.json dist/index.js dist/index.d.ts; do
  grep -Fx "package/node_modules/@remote-ahp/sandboxes/$file" <<<"$contents" >/dev/null
done
