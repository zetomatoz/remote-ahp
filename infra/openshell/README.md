# Deploy Remote AHP with stock OpenShell on Azure

Use this recipe for a **new, two-developer environment**. Each developer gets one persistent, initially empty `/sandbox/workspace` in a Kata VM. The team shares one managed identity for Foundry. Developers need [VS Code and the extension](../../extensions/vscode/docs/setup.md#openshell), a work account and permission to use the service. Only the operator needs Azure or Kubernetes tools.

The installer creates a new resource group and grants access on an existing Foundry account. It leaves existing workspaces alone. To use Azure Container Apps and its project checkout flow, see [ACA sandboxes](../../docs/sandboxes.md).

## Before you start

- Use macOS or Linux with Node 24, npm, curl, OpenSSL 3 on PATH, Azure CLI with Bicep, kubelogin, kubectl compatible with Kubernetes 1.36 and Helm 3. Review the [VS Code Server license](https://code.visualstudio.com/license/server) before building the guest image.
- Sign in as a user in Azure public cloud. The installer reads the signed-in user's object ID. You need permission to create a resource group and its resources, assign roles, run ACR builds and read images, run a deployment in the Foundry resource group and assign **Cognitive Services OpenAI User** on the account.
- Choose a region with AKS 1.36 and quota for two `Standard_D4ads_v6` nodes. One runs platform services. The other runs self-managed Kata on Ubuntu 24.04 and requires nested virtualization. The [Bicep template](azure/cluster.bicep) uses pod range `10.244.0.0/16` and service range `10.96.0.0/16`. Review network policy, public endpoints and cost before applying.
- Use an existing Foundry account in that subscription, reachable at `https://<account>.openai.azure.com` with a Responses-compatible GPT-5 nano deployment. The model deployment name defaults to `gpt-5-nano`.
- Supply a trusted OTLP/HTTP protobuf destination reachable from the OpenShell gateway and supervisors. Use an HTTPS origin such as `https://otel.example.org:4318` without credentials, path or trailing slash. Plain HTTP is accepted only for an in-cluster service such as `http://collector.monitoring.svc.cluster.local:4318`. The exporters append `/v1/logs` and `/v1/traces`. No collector or authentication headers are installed. Restrict ingestion to trusted senders and protect the raw data.

### Developer sign-in

Reuse two approved single-tenant Microsoft Entra app registrations in the subscription's tenant, or have the tenant administrator configure them before deployment. Both IDs in [example.json](example.json) are application (client) IDs. Neither needs a client secret.

| Setting | Configuration |
| --- | --- |
| `apiId` | Expose `api://<apiId>` with v2 access tokens, delegated scope `Sandbox.Use` and app role `Sandbox.Developer` for users and groups. Require assignment on the enterprise app and assign this role to approved developers. |
| `clientId` | Configure a separate public desktop client with loopback redirect `http://localhost`. Add the API's delegated permission and preauthorize this client for `Sandbox.Use` on the API. |

## Deploy

Run from the repository root. Keep the configuration outside the checkout. The preview validates settings and derives names locally.

```sh
bash scripts/install.sh
npm --prefix packages/remote-ahp run build
cp infra/openshell/example.json "$HOME/openshell.json"
```

Edit the file with the app IDs, location, Foundry group, account, deployment and telemetry origin. Choose a unique `suffix` of 6–12 lowercase letters or digits. It determines the group `rg-ahp-<suffix>`, image registry `ahp<suffix>` and DNS name `ahp-<suffix>.<location>.cloudapp.azure.com`.

```sh
node infra/openshell/deploy.mts "$HOME/openshell.json"
az login
az account set --subscription "<subscription>"
az account show --query '{name:name,subscription:id,tenant:tenantId}'
```

**Only run the next step when ready to incur charges.** The installer refuses an existing group. It downloads pinned artifacts, deploys AKS, builds the guest image in ACR, installs and probes Kata, installs agent-sandbox and the stock OpenShell 0.1.15 chart, then exposes the developer endpoint on HTTPS port 443. It checks the public certificate and expects an unauthenticated request to return 403. A failed deployment can leave billable resources behind.

```sh
umask 077
node infra/openshell/deploy.mts "$HOME/openshell.json" --apply > "$HOME/openshell-access.json"
```

On success the access file contains only `host`, `tenant`, `apiId` and `clientId`. Distribute those values as [user settings](../../extensions/vscode/docs/setup.md#openshell) or build [private VSIX packages](../../extensions/vscode/docs/setup.md#preconfigure-a-private-openshell-build) in `dist/openshell/`.

```sh
npm --prefix extensions/vscode run package -- "$HOME/openshell-access.json"
```

**Check the deployment with a developer account.** Run **Remote-AHP: Connect to OpenShell Sandbox**, approve first creation and open `/sandbox/workspace` in Agents. Select the Foundry model and send a short prompt. With manual approval, create a test file. Disconnect and reconnect to check the file persists. A second assigned developer should see a separate empty folder. Confirm both creation events and usage traces at the collector. The installer's 403 check alone cannot establish any of these results.

## How a request works

```mermaid
flowchart TB
    V["VS Code"] -->|"Work account"| E["Microsoft Entra"]
    V <-->|"HTTPS and WSS"| A["Remote AHP edge and intake"]
    A -.->|"Approved reservation"| P["Private provisioner"]
    A <-->|"Assigned session"| C["Workspace connector"]
    C -->|"Create sandbox with owner ID"| G["Stock OpenShell gateway"]
    C <-->|"Private session via OpenShell"| S["Kata guest · Agent Host and Copilot"]
    P <-->|"Shared workload identity"| E
    P -->|"Prepare workspace and renew credential"| G
    G -->|"Provider configuration"| R["Dedicated OpenShell supervisor"]
    S -->|"Responses request with placeholder"| R
    R -->|"Bearer token"| F["Foundry"]
    G -.->|"Creation event with owner"| T["Your OpenTelemetry destination"]
    R -.->|"Copilot traces with sandbox ID"| T
```

**Access.** Remote AHP verifies the developer token, scope, role and owner. After the developer approves creation, the [intake service](fleet-router.mts) reserves a slot. The [private provisioner](fleet-admin.mts) reads that reservation and prepares the OpenShell workspace. The [assigned connector](slot.mts) creates the sandbox with the owner's ID and handles subsequent agent sessions. Kubernetes ConfigMaps hold the reservation and recovery state. OpenShell administration uses internal mutual TLS. The developer needs no SSH access. Stock OpenShell uses SSH internally for sandbox execution.

**Inference.** Only the provisioner's service account is federated to the shared user-assigned managed identity through [AKS Workload Identity](https://learn.microsoft.com/en-us/azure/aks/workload-identity-overview). The provisioner refreshes the credential in each workspace's OpenShell provider before expiry. The guest gets a stable placeholder. The supervisor substitutes the bearer token for the allowed Copilot binary and `POST /openai/v1/responses` to the configured host. The model call goes directly to Foundry. The role covers the account and the path rule cannot restrict the model in the request body. Choose an account with an appropriate access boundary.

**Usage.** The gateway exports the successful `CreateSandbox` audit event with the stored sandbox UUID and `owner-id` tag from the developer's Entra object ID. Copilot reports input and output tokens on individual `chat` spans. The [agent trace relay](https://docs.nvidia.com/openshell/v0.1.15/how-it-works/gateways/configuration#agent-trace-relay) stamps `openshell.sandbox.id` and `openshell.telemetry.source=agent` on the resource. Join that ID to the creation event from the same gateway. This also works when several sandbox IDs belong to one owner.

### Inspect usage offline

Export one uncompressed OTLP protobuf request body per file, up to 4 MiB each, from one trusted gateway and tenant. Put log files before `--traces` and trace files after it. Set `FOUNDRY_DEPLOYMENT` to retain a custom model name.

```sh
node infra/openshell/otel/report.mts create.pb --traces first.pb second.pb
```

The report returns one row per chat call with sandbox, owner, model and input/output counts. It removes duplicate spans, skips parent totals and leaves missing or ambiguous ownership and missing counts as `null`. Keep creation logs for at least as long as usage traces. Prompt and response capture is disabled. Agent reporting and delivery are best effort. Use these observations for monitoring. Billing reconciliation and rate limits require independent controls.

## Operations and removal

This is a small, single-replica setup. The installer runs a privileged Kata installation stage on the dedicated worker. Requalify a replacement worker before admitting guests. Internal certificates expire after **90 days** and require coordinated replacement. Automated rotation, upgrades and recovery from node loss are outside this installer. Disconnecting leaves the cluster, workspaces and charges in place.

After an interrupted deployment, inspect the group and assignment before taking action. Do not replay uncertain creates. Substitute your suffix below. If the parent deployment failed, check the nested deployment `ahp-<suffix>-inference` in the existing Foundry resource group and the role assignments on the account.

```sh
group="rg-ahp-<suffix>"
az deployment group show -g "$group" -n openshell --query properties.outputs
```

To retire an environment, first back up its workspaces and check the selected subscription. Match `grantId` to the exact account, role and `inferencePrincipal` in the outputs. Revoke that specific external assignment before deleting only the new deployment group. Deleting the group destroys its workspaces. Keep the existing Foundry group, tenant apps and telemetry destination.

```sh
grantId=$(az deployment group show -g "$group" -n openshell --query properties.outputs.grantId.value -o tsv)
az role assignment delete --ids "$grantId"
az group delete --name "$group"
```
