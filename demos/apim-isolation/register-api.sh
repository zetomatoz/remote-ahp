#!/usr/bin/env bash
# For a disposable lab only. Print the application ID to stdout. Save it in your recovery record.
set -euo pipefail
[[ "$run" =~ ^[a-f0-9]{12}$ && "$sub" == "$(az account show --query id -o tsv)" ]]
[[ "$(az group show -n "rg-ahp-pilot-$run" --query tags.remoteAhpPilot -o tsv)" = "$run" ]]
case "$1" in
    host) scope=Sandbox.Use ;;
    git) scope=Fixture.Git ;;
    *) exit 2 ;;
esac
name="ahp-$1-$run"
test "$(az ad app list --display-name "$name" --query 'length(@)' -o tsv)" = 0
client=04b07795-8ddb-461a-bbee-02f9e1bf7b46
app=$(az ad app create --display-name "$name" --sign-in-audience AzureADMyOrg --query appId -o tsv)
echo "Recovery: $name $app" >&2
id=$(az ad app show --id "$app" --query id -o tsv)
sid=$(node -p 'crypto.randomUUID()')
uri="https://graph.microsoft.com/v1.0/applications/$id"
# Graph must see the existing permission before it can preauthorize a client for it.
az rest -m patch -u "$uri" --body "{
    \"identifierUris\":[\"api://$app\"],
    \"api\":{\"oauth2PermissionScopes\":[{
        \"id\":\"$sid\",\"type\":\"User\",\"value\":\"$scope\",\"isEnabled\":true,
        \"adminConsentDisplayName\":\"Use the disposable $scope pilot\",
        \"adminConsentDescription\":\"Permit the signed-in user to access the isolated $name pilot.\",
        \"userConsentDisplayName\":\"Use the $scope pilot\",
        \"userConsentDescription\":\"Access the isolated $name pilot.\"
    }]}
}" -o none
test "$(az ad app show --id "$app" --query 'api.oauth2PermissionScopes[0].id' -o tsv)" = "$sid"
az rest -m patch -u "$uri" --body "{\"api\":{\"preAuthorizedApplications\":[{\"appId\":\"$client\",\"delegatedPermissionIds\":[\"$sid\"]}]}}" -o none
az ad sp create --id "$app" -o none
echo "$app"
