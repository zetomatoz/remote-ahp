#!/bin/bash
set -euo pipefail
test "$(id -un)" = acaprobe
test -f /.dockerenv
test ! -S /var/run/docker.sock
cd /workspace
case "${SSH_ORIGINAL_COMMAND:-}" in
  identity) id -un; hostname; readlink /proc/self/ns/mnt ;;
  binary) exec cat ;;
  build) exec bash scripts/check.sh local ;;
  *) exit 64 ;;
esac
