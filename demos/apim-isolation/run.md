# Reproduce the shared sandbox pilot

Use an approved disposable Azure subscription and tenant. This lab creates billable resources and a temporary single-tenant API registration. It needs a trusted administrator with permission to create groups and roles, register an application, create its service principal and delete those resources. Use a new group for every run. Never point this at an existing sandbox group.

Run these Bash commands from the repository root with Azure CLI signed in as a user, OpenSSL and Node 24. Verify the active account, subscription, tenant and contact email before starting. The pilot targets East US 2 with the sandbox data API `2026-09-01-preview`. Check that Microsoft.App, Microsoft.ApiManagement, Microsoft.ManagedIdentity and Microsoft.ContainerInstance are registered and allow Consumption APIM, a shared sandbox group and up to six one-core test container groups. Stopped container groups can still count against quota.

## Create the isolated foundation

```bash
set -eu
az account show --query '{subscription:name,id:id,tenant:tenantId,contact:user.name}'
export sub=$(az account show --query id -o tsv)
export run=$(openssl rand -hex 6)
rg=rg-ahp-pilot-$run
apim=ahpgw$run
sg=ahpsg$run
scope=/subscriptions/$sub/resourceGroups/$rg/providers/Microsoft.App/sandboxGroups/$sg
lab=demos/apim-isolation
test "$(az group exists --name "$rg")" = false
az group create -n "$rg" -l eastus2 --tags remoteAhpPilot="$run" -o none
az rest -m put -u "https://management.azure.com$scope?api-version=2026-07-01" \
  --body "{\"location\":\"eastus2\",\"tags\":{\"remoteAhpPilot\":\"$run\"},\"properties\":{}}" -o none
az apim create -g "$rg" -n "$apim" -l eastus2 --sku-name Consumption --sku-capacity 0 \
  --publisher-name "Remote AHP DEV pilot" --publisher-email "$(az account show --query user.name -o tsv)" \
  --enable-managed-identity --tags remoteAhpPilot="$run" -o none
for user in alpha beta; do
  az identity create -g "$rg" -n "$user" --tags remoteAhpPilot="$run" -o none
done
operator=$(az ad signed-in-user show --query id -o tsv)
gateway=$(az apim show -n "$apim" -g "$rg" --query identity.principalId -o tsv)
role=c24cf47c-5077-412d-a19c-45202126392c
az role assignment create --assignee-object-id "$operator" --assignee-principal-type User --scope "$scope" --role "$role" -o none
az role assignment create --assignee-object-id "$gateway" --assignee-principal-type ServicePrincipal --scope "$scope" --role "$role" -o none
az role assignment list --scope "$scope" --include-inherited -o table
```

Only the APIM system identity and the trusted lab operator get the group-scoped SandboxGroup Data Owner role. Stop if either test identity can manage infrastructure or the sandbox group. Allow time for propagation. Keep the pilot suffix and subscription ID for recovery.

## Set up the API audience and image

The test clients request a token for a separate application ID URI. In DEV, requesting a token for APIM's own managed identity failed. The registration below has no secret, redirect, API permission or tenant-wide consent. APIM requires the exact tenant, audience and two permitted client and object IDs. Do not use this app-only policy for interactive users.

```bash
apiId=$(az ad app create --display-name "ahp-api-$run" --sign-in-audience AzureADMyOrg --query appId -o tsv)
echo "Pilot $run, API $apiId"
az ad app update --id "$apiId" --identifier-uris "api://$apiId"
spId=$(az ad sp create --id "$apiId" --query id -o tsv)
node "$lab/image.mts"
```

Record the disk ID printed on the `Ready` line. The image builder has no open port and a one-hour lifetime. If interrupted during the offline build, pass the verified builder ID to `image.mts` to reuse it. Inspect inventory before retrying any uncertain commit.

```bash
read -r -p 'Ready disk ID: ' disk
node "$lab/gateway.mts" "$apiId" "$disk"
```

## Run the clients

Allow time for gateway propagation. The client gets its own tokens inside Azure. Each test mode creates a fresh container group. Keep both create clients until the last test because their logs provide the original IDs and synthetic markers. Check the [expected results](README.md#observed-results) and stop if any assertion fails.

```bash
for user in alpha beta; do node "$lab/driver.mts" create "$user" "$apiId" "$disk"; done
node "$lab/audit.mts" "$disk" alpha beta
for user in alpha beta; do node "$lab/driver.mts" cross "$user" "$apiId" "$disk"; done
node "$lab/audit.mts" "$disk" alpha beta
node "$lab/driver.mts" remove alpha "$apiId" "$disk"
node "$lab/audit.mts" "$disk" beta
node "$lab/driver.mts" remove beta "$apiId" "$disk"
node "$lab/audit.mts" "$disk"
```

## Clean up even after a failed run

Use the same subscription, tenant and recorded identifiers. Inspect both ARM inventory and the group's data-plane inventory. On interruption, reconcile only sandboxes and images bearing this pilot's label. Wait for deletion or remove those exact resources as the operator. Stop on unknown resources or inconsistent labels. Check for unexpected role grants. Remove the temporary Entra objects separately because they live outside the resource group.

```bash
test "$(az account show --query id -o tsv)" = "$sub"
test "$(az group show -n "$rg" --query tags.remoteAhpPilot -o tsv)" = "$run"
az resource list -g "$rg" --query '[].{resource:name,type:type,run:tags.remoteAhpPilot}' -o table
test "$(az resource list -g "$rg" --query "[?tags.remoteAhpPilot!='$run'].name | length(@)" -o tsv)" = 0
endpoint=https://management.eastus2.azuredevcompute.io/subscriptions/$sub/resourceGroups/$rg/sandboxGroups/$sg
resource=https://management.azuredevcompute.io
version=2026-09-01-preview
test "$(az rest -m get -u "$endpoint/sandboxes?api-version=$version" --resource "$resource" --query 'length(value)' -o tsv)" = 0
test "$(az rest -m get -u "$endpoint/diskimages/$disk?api-version=$version" --resource "$resource" --query 'labels."remote-ahp"' -o tsv)" = "$run"
az rest -m delete -u "$endpoint/diskimages/$disk?api-version=$version" --resource "$resource" -o none
test "$(az ad app show --id "$apiId" --query displayName -o tsv)" = "ahp-api-$run"
test "$(az ad sp show --id "$apiId" --query id -o tsv)" = "$spId"
az ad sp delete --id "$spId"
az ad app delete --id "$apiId"
az group delete -n "$rg" --subscription "$sub" --yes
az group exists -n "$rg" --subscription "$sub"
az ad app list --filter "appId eq '$apiId'" --query 'length(@)'
az ad sp list --filter "appId eq '$apiId'" --query 'length(@)'
```

Expect `false`, `0` and `0` for active resources. Azure may retain recoverable deleted records. A partial setup may have created only a subset of these objects. Verify which exist and use only the corresponding cleanup steps.
