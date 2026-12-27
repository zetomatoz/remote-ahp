# Reproduce the Agent Host and Git pilot

This lab creates billable resources, uses public authenticated HTTPS endpoints and requires permission to register single-tenant Entra APIs and assign group-scoped roles. Run it in a new disposable group. It supports only the built-in synthetic Git fixture. Do not supply a private repository URL, PAT, Azure DevOps token or real project data.

Use Bash, Azure CLI, Node 24, macOS and VS Code Stable. Start in the repository root. The desktop harness expects the Marketplace package built from this checkout and the compiled provisioning library. Run `bash scripts/install.sh` on a fresh checkout and `bash scripts/check.sh` to build and check the package. For an offline smoke test run `node demos/apim-isolation/editor.cts --offline` and `node --test demos/apim-isolation/*.test.mts`.

## 1. Prepare an isolated group and disk

Follow only [Create the isolated foundation](run.md#create-the-isolated-foundation). Skip the loop that creates Alpha and Beta. Leave the shell open with `run`, `sub`, `lab`, `rg`, `operator` and the gateway identity set. For this lab one account acts both as the trusted operator and the signed-in developer. Record all printed recovery IDs. The CLI must stay on the original tenant, account and subscription.

```bash
set -eu
export operator
apiId=$(bash "$lab/register-api.sh" host)
export apiId
node "$lab/host-image.mts"
read -r -p 'Ready disk ID: ' disk
node "$lab/gateway.mts" "$apiId" "$disk" "$operator"
```

The operator preauthorizes Azure CLI for one delegated pilot permission. No app secret or tenant-wide grant is required. Allow time for Entra, APIM and role propagation. The builder limits downloads to pinned VS Code and NuGet assets, closes egress, builds the sample offline and commits a private disk. On interruption reconcile the printed builder or disk ID before retrying.

## 2. Create, connect and reconnect

```bash
node "$lab/connect.mts" create
read -r -p 'Workspace ID printed by the client: ' wid
```

The desktop driver opens and closes two isolated VS Code sessions. Expect one prompt and save on the first launch and zero on the second. The workspace remains until explicit deletion or its one-hour expiry. The client keeps no recovery copy of the key. If interrupted after creation, use the printed workspace ID to clean up before retrying. Avoid replaying an uncertain create or activation.

## 3. Choose a Git test

Create a fresh synthetic Git remote for each run. The harness makes a single push to a new scratch branch. Save the ID from the `Git fixture sandbox` line. The fixture accepts a synthetic credential at the application layer. Its ACA ingress permits unauthenticated traffic up to that verifier.

```bash
node "$lab/git-fixture.mts" create "$operator"
read -r -p 'Git fixture sandbox ID: ' fixture
```

For the synthetic-only test run the following commands. Azure CLI authorizes the policy changes. Git uses a random test credential injected by ACA.

```bash
node "$lab/git-gateway.mts" "$wid" "$fixture" "$operator" "$disk"
node "$lab/git-check.mts" "$wid" "$fixture" "$disk"
```

For the delegated test, use a fresh fixture and a separate temporary registration. This path stores a short-lived, fixture-only **user access token** in the group's secret store. Group administrators with reveal permission can read it. Obtain authorization for this step, isolate the group and disable request tracing. Do not run in a shared production group.

```bash
gitApp=$(bash "$lab/register-api.sh" git)
node "$lab/git-entra.mts" deploy "$fixture" "$gitApp" "$operator"
node "$lab/git-gateway.mts" "$wid" "$fixture" "$operator" "$disk" --entra-fixture
(
  set -eu
  trap 'node "$lab/git-entra.mts" revoke "$fixture" "$gitApp" "$operator"' EXIT
  node "$lab/git-entra.mts" authorize "$fixture" "$gitApp" "$operator"
  node "$lab/git-check.mts" "$wid" "$fixture" "$disk" --entra-fixture
)
```

The [test](git-check.mts) verifies the initial denial, cloned SHA, pull after a server-side update, denied read-only push, successful scratch push, unchanged main branch and denial after closing access. Never retry an uncertain push. Inspect the refs and request counters with `node "$lab/git-fixture.mts" verify "$fixture" "$operator"`. Close egress and delete the fixture before creating another one.

## 4. Clean up on completion or interruption

Only act on verified resources from the recorded run. If interrupted, check which steps completed, use the matching IDs and skip objects already confirmed absent. Revoke any delegated secret first. The explicit revoke also covers a terminated shell that missed its exit trap.

```bash
if [[ -n "${gitApp:-}" ]]; then
  node "$lab/git-entra.mts" revoke "$fixture" "$gitApp" "$operator"
fi
node "$lab/git-fixture.mts" delete "$fixture" "$operator"
node "$lab/connect.mts" remove "$wid"
node "$lab/audit.mts" "$disk"
```

Check the sandbox group for leftover secrets, disks and builders. Confirm zero sandboxes and the expected labels. Verify the resource group and all its resources still carry the exact pilot tag. Stop on any unrelated resource. Remove the private disk, each temporary registration and the group.

```bash
test "$(az account show --query id -o tsv)" = "$sub"
test "$(az group show -n "$rg" --query tags.remoteAhpPilot -o tsv)" = "$run"
az resource list -g "$rg" --query '[].{resource:name,type:type,run:tags.remoteAhpPilot}' -o table
test "$(az resource list -g "$rg" --query "[?tags.remoteAhpPilot!='$run'].name | length(@)" -o tsv)" = 0
endpoint=https://management.eastus2.azuredevcompute.io/subscriptions/$sub/resourceGroups/$rg/sandboxGroups/$sg
resource=https://management.azuredevcompute.io
version=2026-09-01-preview
test "$(az rest -m get -u "$endpoint/diskimages/$disk?api-version=$version" --resource "$resource" --query 'labels."remote-ahp"' -o tsv)" = "$run"
az rest -m delete -u "$endpoint/diskimages/$disk?api-version=$version" --resource "$resource" -o none
for purpose in git host; do
  id="$apiId"
  if [[ "$purpose" = git ]]; then id="${gitApp:-}"; fi
  if [[ -z "$id" ]]; then continue; fi
  test "$(az ad app show --id "$id" --query displayName -o tsv)" = "ahp-$purpose-$run"
  test "$(az ad sp show --id "$id" --query displayName -o tsv)" = "ahp-$purpose-$run"
  az ad sp delete --id "$id"
  az ad app delete --id "$id"
  az ad app list --filter "appId eq '$id'" --query 'length(@)'
  az ad sp list --filter "appId eq '$id'" --query 'length(@)'
done
az group delete -n "$rg" --subscription "$sub" --yes
az group exists -n "$rg" --subscription "$sub"
```

Expect zero active applications and service principals for each ID and `false` for the resource group. Azure may retain soft-deleted records.
