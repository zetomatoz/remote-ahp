#!/usr/bin/env bash
# One-time, incremental install of a dedicated sandbox group in an existing RG.
set -euo pipefail
cd "$(dirname "$0")"
: "${SUBSCRIPTION:?Set SUBSCRIPTION to a UUID}" "${RG:?Set RG to an existing resource group}"
REGION=${REGION:-eastus2}
[[ -z "${EXISTING_SUBNET_ID:-}${EXISTING_DNS_ZONE_ID:-}${ACAWSS_RUN:-}" ]] || exit 2
[[ ${1:-} == --deploy ]] || { echo 'Review SSH.md before --deploy.' >&2; exit 2; }
azure() { az "$@" --subscription "$SUBSCRIPTION" --only-show-errors; }
[[ $(az account show --query id -o tsv) == "$SUBSCRIPTION" ]]
[[ $(azure group exists -n "$RG") == true ]]
[[ $REGION =~ ^[a-z0-9]+$ ]]
# Existing unrelated resources may share this group. Never reuse a named experiment resource.
azure resource list -g "$RG" --query '[].name' -o json | python3 -c '
import json, sys
zone = "privatelink." + sys.argv[1] + ".azurecontainerapps.io"
if any(x.lower().startswith(("acawss-", zone)) for x in json.load(sys.stdin)):
    sys.exit("Naming collision. Inspect the existing foundation before continuing.")' "$REGION"
[[ $(azure deployment group list -g "$RG" --query "length([?starts_with(name,'acawss-')])" -o tsv) == 0 ]]
operator=''
if [[ ${GRANT_OPERATOR:-no} == yes ]]; then
  operator=$(az ad signed-in-user show --query id -o tsv)
  [[ -n $operator ]]
fi
deploy() {
  local name=$1 template=$2
  shift 2
  azure deployment group create -g "$RG" -n "$name" --mode Incremental \
    --template-file "$template" --parameters "location=$REGION" "$@" -o none
}
trap 'echo "Check acawss-pe after partial deployment. Never delete this resource group." >&2' EXIT
deploy acawss-network main.bicep
trap 'bash endpoint.sh off || { echo "Verify endpoint cleanup immediately" >&2; exit 1; }' EXIT
bash endpoint.sh on
deploy acawss-sandbox main.bicep linkSandbox=true "operatorObjectId=$operator"
deploy acawss-probe-id client-identity.bicep
echo "Foundation ready. Removing the hourly endpoint until the next run."
