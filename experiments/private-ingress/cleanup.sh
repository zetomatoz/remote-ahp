#!/usr/bin/env bash
# Remove only the disposable group the operator explicitly names and confirms.
set -euo pipefail
: "${SUBSCRIPTION:?Set the test subscription ID}"
: "${RG:?Set the disposable group name}"
azure() { az "$@" --only-show-errors --subscription "$SUBSCRIPTION"; }
[[ "$(azure group show -n "$RG" --query tags.purpose -o tsv)" == aca-private-echo ]] || exit 1
[[ "$(azure group show -n "$RG" --query tags.disposable -o tsv)" == yes ]] || exit 1
azure resource list -g "$RG" --query '[].{resource:name,kind:type}' -o table
echo "Review the list above. Do not continue if the group contains unrelated resources."
read -rp "Enter the disposable group name to delete its contents and group: " confirm
[[ "$confirm" == "$RG" ]] || exit 1
group=$(azure resource list -g "$RG" --resource-type Microsoft.App/sandboxGroups --query '[0].name' -o tsv)
region=$(azure group show -n "$RG" --query location -o tsv)
sub=$(azure account show --query id -o tsv)
sandbox() { aca -s "$sub" -g "$RG" --region "$region" --sandbox-group "$group" sandbox "$@"; }
if [[ -n "$group" ]]; then
  inventory=$(sandbox list -o json)
  ids=$(python3 -c 'import json,sys; print(*[s["id"] for s in json.load(sys.stdin)],sep="\n")' <<<"$inventory")
  for id in $ids; do
    sandbox delete --id "$id" --yes
  done
  aca -s "$sub" -g "$RG" --region "$region" sandboxgroup delete --name "$group" --yes
fi
azure group delete -n "$RG" --yes
[[ "$(azure group exists -n "$RG")" == false ]]
echo "Test group removed. Subscription budgets are independent."
