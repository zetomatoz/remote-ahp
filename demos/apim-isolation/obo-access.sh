#!/usr/bin/env bash
# Temporary access on a pre-existing model account. Keep its lifecycle separate from the lab RG.
set -euo pipefail
umask 077
[[ "$#" == 1 && "$run" =~ ^[a-f0-9]{12}$ && "$modelsrg" =~ ^[a-zA-Z0-9._-]+$ && "$account" =~ ^[a-z][a-z0-9]{2,40}$ ]]
for id in "$sub" "$tenant" "$alpha" "$beta"; do
    [[ "$id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]]
done
[[ "$alpha" != "$beta" && "$(az account show --subscription "$sub" --query tenantId -o tsv)" == "$tenant" ]]
d="tests/results/obo-$run"
[[ -d "$d" && ! -L "$d" ]]
rg="rg-ahp-pilot-$run"
scope="/subscriptions/$sub/resourceGroups/$modelsrg"
foundry="$scope/providers/Microsoft.CognitiveServices/accounts/$account"
workspace="/subscriptions/$sub/resourceGroups/$rg/providers/Microsoft.OperationalInsights/workspaces/ahplogs$run"
role="Remote AHP pilot responses $run"
action=Microsoft.CognitiveServices/accounts/OpenAI/responses/write
diag="remote-ahp-obo-$run"
definitions() {
    az role definition list --subscription "$sub" --scope "$foundry" --custom-role-only true --only-show-errors -o json |
        jq -c --arg name "$role" '[.[]|select(.roleName==$name)]'
}
diagnostics() {
    az monitor diagnostic-settings list --resource "$foundry" --only-show-errors -o json |
        jq -c --arg name "$diag" '[.[]|select(.name==$name)]'
}
assignments() {
    az role assignment list --subscription "$sub" --scope "$foundry" --only-show-errors -o json |
        jq -c --arg role "$1" '[.[]|select(.roleDefinitionId|endswith("/"+$role))]'
}
case "$1" in
    create)
        [[ "$(az group show --subscription "$sub" -n "$rg" --query tags.remoteAhpPilot -o tsv)" == "$run" ]]
        [[ ! -e "$d/role" && "$(definitions)" == '[]' && "$(diagnostics)" == '[]' ]]
        jq -n --arg name "$role" --arg scope "$scope" --arg action "$action" '{
            Name:$name, IsCustom:true, Description:"Disposable Remote AHP pilot. Create Responses only.",
            Actions:[], NotActions:[], DataActions:[$action], NotDataActions:[], AssignableScopes:[$scope]
        }' > "$d/role.json"
        az role definition create --subscription "$sub" --role-definition "$d/role.json" --query name -o tsv > "$d/role"
        id=$(cat "$d/role")
        [[ "${#id}" == 36 ]]
        for label in alpha beta; do
            az role assignment create --subscription "$sub" --assignee-object-id "${!label}" --assignee-principal-type User \
                --role "$id" --scope "$foundry" --query id -o tsv > "$d/$label-assignment"
        done
        az monitor diagnostic-settings create -n "$diag" --resource "$foundry" --workspace "$workspace" \
            --logs '[{"category":"RequestResponse","enabled":true}]' --only-show-errors -o none
        ;;
    verify|cleanup|gone) ;;
    *) echo "Use create, verify, cleanup or gone." >&2; exit 1 ;;
esac
current=$(diagnostics)
if [[ "$current" != '[]' ]]; then
    jq -e --arg target "$workspace" 'length==1 and (.[0].workspaceId|ascii_downcase)==($target|ascii_downcase)
        and [.[0].logs[]|select(.enabled)|.category]==["RequestResponse"]' <<< "$current" >/dev/null
    if [[ "$1" == cleanup ]]; then
        az monitor diagnostic-settings delete --resource "$foundry" -n "$diag" --only-show-errors
    fi
else
    [[ "$1" == cleanup || "$1" == gone ]]
fi
defs=$(definitions)
if [[ "$defs" != '[]' ]]; then
    id=$(cat "$d/role")
    jq -e --arg id "$id" --arg scope "$scope" --arg action "$action" 'length==1 and .[0].name==$id and
       .[0].assignableScopes==[$scope] and (.[0].permissions|length)==1 and .[0].permissions[0].actions==[]
       and .[0].permissions[0].dataActions==[$action]' <<< "$defs" >/dev/null
    roles=$(assignments "$id")
    for label in alpha beta; do
        matches=$(jq -c --arg who "${!label}" '[.[]|select(.principalId==$who)]' <<< "$roles")
        if [[ "$matches" == '[]' && "$1" == cleanup ]]; then continue; fi
        assignment=$(cat "$d/$label-assignment")
        jq -e --arg scope "$foundry" --arg ref "$assignment" 'length==1 and .[0].principalType=="User"
            and .[0].id==$ref and (.[0].scope|ascii_downcase)==($scope|ascii_downcase)' <<< "$matches" >/dev/null
        if [[ "$1" == cleanup ]]; then
            az role assignment delete --subscription "$sub" --ids "$assignment" --only-show-errors
        fi
    done
    if [[ "$1" == cleanup ]]; then
        [[ "$(assignments "$id")" == '[]' ]]
        az role definition delete --subscription "$sub" --scope "$scope" --name "$id" --custom-role-only true --only-show-errors
    fi
else
    [[ "$1" == cleanup || "$1" == gone ]]
fi
if [[ "$1" == gone || "$1" == cleanup ]]; then
    [[ "$(diagnostics)" == '[]' && "$(definitions)" == '[]' ]]
    if [[ -s "$d/role" ]]; then [[ "$(assignments "$(cat "$d/role")")" == '[]' ]]; fi
    echo 'No pilot diagnostic setting, custom role or matching assignments.'
else
    echo 'Both account-scoped Responses grants and the diagnostic destination verified.'
fi
