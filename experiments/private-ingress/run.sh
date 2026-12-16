#!/usr/bin/env bash
# Run from a private client or request the disposable in-VNet client with CLIENT=aci.
set -euo pipefail
cd "$(dirname "$0")"
: "${SUBSCRIPTION:?Set SUBSCRIPTION to a non-production Azure subscription ID}"
: "${RG:?Choose a NEW disposable resource group}"
REGION=${REGION:-westus2}
CLIENT=${CLIENT:?Set CLIENT to aci for a new VNet or workstation for an existing network}
SUBNET=${EXISTING_SUBNET_ID:-}
ZONE=${EXISTING_DNS_ZONE_ID:-}
[[ -z "$ZONE" && -z "$SUBNET" || -n "$ZONE" && -n "$SUBNET" ]] || { echo 'Supply both existing IDs or neither.' >&2; exit 2; }
[[ "$CLIENT" == workstation || "$CLIENT" == aci ]] || exit 2
[[ "$CLIENT" != aci || -z "$SUBNET" ]] || { echo 'Use an existing private workstation with existing networks.' >&2; exit 2; }
[[ "$CLIENT" != workstation || -n "$SUBNET" ]] || { echo 'Provide a routed subnet and linked DNS for workstation mode.' >&2; exit 2; }
[[ "${1:-}" == --deploy ]] || { echo 'Review README.md before using --deploy.' >&2; exit 2; }
command -v aca >/dev/null
az bicep version >/dev/null
command -v python3 >/dev/null
aca sandbox validate --file sandbox.yaml
azure() { az "$@" --only-show-errors --subscription "$SUBSCRIPTION"; }
out() { azure deployment group show -g "$RG" -n "$1" --query "properties.outputs.$2.value" -o tsv; }
SUB=$(azure account show --query id -o tsv)
[[ "$(az account show --query id -o tsv)" == "$SUB" ]] || { echo 'Active Azure CLI identity must match the target subscription.' >&2; exit 1; }
[[ "$(azure group exists -n "$RG")" == false ]] || { echo 'Refusing to reuse a resource group.' >&2; exit 1; }
operatorId=''
if [[ "$CLIENT" == workstation || "${GRANT_OPERATOR:-no}" == yes ]]; then
  operatorId=$(az ad signed-in-user show --query id -o tsv)
fi
grantId=''
if [[ "${GRANT_OPERATOR:-no}" == yes ]]; then grantId=$operatorId; fi
azure group create -l "$REGION" -n "$RG" --tags purpose=aca-private-echo disposable=yes -o none
echo "Dedicated group created: $RG. Remove it after testing to stop endpoint charges."
trap 'echo "Cleanup required: SUBSCRIPTION=$SUBSCRIPTION RG=$RG bash cleanup.sh" >&2' EXIT
params=("existingSubnetId=$SUBNET" "existingDnsZoneId=$ZONE")
deploy() {
  local name=$1 template=$2
  shift 2
  azure deployment group create -g "$RG" -n "$name" --template-file "$template" "$@" -o none
}
deploy private-net main.bicep --parameters "${params[@]}"
environment=$(out private-net environmentId)
endpoint=$(out private-net endpointName)
group=$(out private-net sandboxGroup)
[[ "$(azure resource show --ids "$environment" --api-version 2026-07-01 --query properties.publicNetworkAccess -o tsv)" == Disabled ]]
[[ "$(azure network private-endpoint show -g "$RG" -n "$endpoint" --query 'privateLinkServiceConnections[0].privateLinkServiceConnectionState.status' -o tsv)" == Approved ]]
nic=$(azure network private-endpoint show -g "$RG" -n "$endpoint" --query 'networkInterfaces[0].id' -o tsv)
ip=$(azure network nic show --ids "$nic" --query 'ipConfigurations[0].privateIPAddress' -o tsv)
# This second deployment is the only step linking the newly created sandbox group.
deploy private-sandbox main.bicep --parameters "${params[@]}" linkSandbox=true "operatorObjectId=$grantId"
principal=$operatorId
if [[ "$CLIENT" == aci ]]; then
  deploy client-id client-identity.bicep
  principal=$(out client-id principalId)
fi
sandbox() { aca -s "$SUB" -g "$RG" --region "$REGION" --sandbox-group "$group" sandbox "$@"; }
for n in {1..12}; do
  if inventory=$(sandbox list -o json); then break; fi
  sleep 15
done
python3 -c 'import json,sys; sys.exit(json.load(sys.stdin)!=[])' <<<"$inventory"
sandbox apply --file sandbox.yaml
id=$(sandbox list -o json | python3 -c 'import json,sys; (s,)=json.load(sys.stdin);print(s["id"])')
sandbox fs write --id "$id" --path /tmp/acatun-echo.py --file echo.py
host=$(python3 -B ingress.py --subscription "$SUB" --rg "$RG" --group "$group" --sandbox "$id" \
    --endpoint "$endpoint" --principal "$principal" --add)
echo "Verified Entra policy on $host"
sandbox exec --id "$id" -c 'nohup python3 -B /tmp/acatun-echo.py --sandbox >/tmp/acatun-echo.log 2>&1 </dev/null & echo $! >/tmp/acatun-echo.pid'
sleep 3
sandbox exec --id "$id" -c 'kill -0 "$(cat /tmp/acatun-echo.pid)"'
if [[ "$CLIENT" == workstation ]]; then
  python3 -B probe.py --host "$host" --ip "$ip"
else
  deploy wss-probe probe.bicep --parameters host="$host" endpointIp="$ip" subnetId="$(out private-net probeSubnetId)" \
    identityClientId="$(out client-id clientId)" userAssignedIdentityId="$(out client-id identityId)"
  for n in {1..60}; do
    state=$(azure container show -g "$RG" -n aca-tunnel-echo-probe --query 'containers[0].instanceView.currentState.state' -o tsv)
    [[ "$state" == Terminated ]] && break
    sleep 5
  done
  logs=$(azure container logs -g "$RG" -n aca-tunnel-echo-probe --container-name probe)
  printf '%s\n' "$logs"
  grep -Fq 'PASS authenticated private WebSocket and reconnect' <<<"$logs"
fi
