#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
status=0
result=$(node demos/shared/fixture/anonymous-get.mjs 2>&1) || status=$?
if [[ $status != 2 || "$result" != 'AnonymousGet failed: expected HTTP 401, received HTTP 200' ]]; then
  printf 'Unexpected fixture outcome (%s) %s\n' "$status" "$result" >&2
  exit 1
fi
echo 'PASS AnonymousGet expected 401, received 200, exit 2'
