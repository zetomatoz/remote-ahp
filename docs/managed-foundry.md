# Copilot CLI and Foundry in Managed Mode

**Can I see token usage per developer?** Yes, when Foundry logs the caller and token counts. Choose how the platform authenticates inference before deploying the gateway. Both options keep the model credential outside the sandbox.

| Decision | [Delegated user access](#delegated-user-access) | [Dedicated managed identities](#dedicated-managed-identities) |
| --- | --- | --- |
| Who has permission on Foundry? | The developer, directly or through a group | A dedicated managed identity for each mapped owner |
| What does Foundry see? | The developer's Entra object ID | The identity's principal ID |
| Who obtains the model token? | APIM exchanges a verified user token with Entra for each matching request | The ACA proxy obtains the managed identity token directly |
| What does the developer do? | Authorize model access separately from Git | No additional model sign-in |
| How do I report usage? | [Filter by verified user IDs](delegated-usage.md) | [Join principal IDs to the owner map](#report-token-usage-by-developer) |

This optional integration requires **0.13.0 or later** of either VS Code edition, updated Managed gateway policies and a verified platform image. You can also omit all Foundry parameters for Git only. [Direct Mode](workspace-profiles.md#copilot-cli-and-foundry) uses its own configuration and has no Managed credential enrollment.

## Platform setup

Use a dedicated, empty sandbox group. Follow the [Managed Mode deployment guide](enterprise.md#platform-setup) with one of the two paths below. For an upgrade, pause provisioning and drain workspaces through the old gateway before changing attached identities. The builder and gateway use [ACA identity settings](https://sandboxes.azure.com/docs/sandboxes/identity) with `lifecycle: None` on every attached identity to keep credentials out of the guest.

Both paths require an existing Azure public cloud Foundry account (`AIServices`) in the same subscription. Its custom subdomain must match the account name. Use a ready OpenAI Responses deployment and verify outbound HTTPS access from ACA to `https://<account>.services.ai.azure.com/openai/v1/responses`. A private Agent Host ingress does not establish this outbound route.

Copy the parameter file for your path to `$HOME/ahp-enterprise.parameters.json`. Set the account and deployment, and include `foundryResourceGroup` if the account lives in a different resource group. Use these variables after selecting the subscription and defining `rg` as in [platform step 1](enterprise.md#1-prepare-the-dedicated-resources).

```sh
config="$HOME/ahp-enterprise.parameters.json"
foundry=$(jq -re '.parameters.foundryAccount.value' "$config")
foundryRg=$(jq -r '.parameters.foundryResourceGroup.value // empty' "$config")
foundryRg=${foundryRg:-$rg}
accountId=$(az cognitiveservices account show -g "$foundryRg" -n "$foundry" --query id -o tsv)
```

### Delegated user access

Use [example-delegated.json](../infra/enterprise/example-delegated.json). Omit `foundryIdentities`. Run the regular foundation, gateway and image steps in [the platform guide](enterprise.md#1-prepare-the-dedicated-resources). The only identity attached to the sandbox group authenticates the ACA proxy to the webhook. The gateway offers this model to all its authorized developers. Each needs their own model authorization before creating a workspace.

**1. Register two applications in Entra.** Complete the [three base registrations](enterprise.md#3-configure-entra-and-credential-manager) first. Then create two additional confidential, single-tenant applications and enable their enterprise applications in the same tenant. Keep public-client flows and SPA redirects disabled. Record lowercase **application (client) IDs** in the parameters. Remove unrelated API permissions, including any default Microsoft Graph `User.Read`, from these two applications.

| Application | Entra configuration |
| --- | --- |
| Platform API · `foundryApplicationId` | Set the Application ID URI to `api://<foundryApplicationId>` and the manifest's `api.requestedAccessTokenVersion` to `1`. Expose exactly one enabled delegated scope, `Inference.Use`. Add only the delegated Microsoft Cognitive Services permission `user_impersonation`. |
| Credential Manager web client · `foundryClientId` | Configure the sole Web redirect `https://authorization-manager.consent.azure-apim.net/redirect/apim/<apim-name>`. Request only the platform API's delegated `Inference.Use` permission. Use the actual APIM service name, even with a custom gateway domain. |

Verify the Microsoft Cognitive Services enterprise application is enabled in the tenant. [Preflight](../infra/enterprise/preflight.mts) checks its application ID `7d312290-28c8-473c-a0ed-8e53749b6d6d` and delegated scope ID `5f1e8914-a52b-429f-9324-91b92b81adaf`. The platform API gives APIM a signed user token it can check against the sandbox owner before requesting a Foundry token. [The delegation diagram](delegated-inference.md) shows why the extra exchange matters.

**2. Arrange consent and model access.** There are two delegated grants. The developer can authorize the web client for `Inference.Use` during browser enrollment if tenant policy permits. Arrange [downstream consent](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow#gaining-consent-for-the-middle-tier-application) for the platform API to use Cognitive Services `user_impersonation` before the first exchange. A background webhook cannot complete a consent or Conditional Access prompt.

For a limited rollout, an authorized directory administrator can pregrant both permissions [per user](https://learn.microsoft.com/en-us/graph/api/oauth2permissiongrant-post?view=graph-rest-1.0) with `consentType: Principal` and the developer's object ID as `principalId`. The two client → resource pairs are web client → platform API and platform API → Microsoft Cognitive Services. The grant's `clientId` and `resourceId` take **service principal object IDs**. This approach avoids tenant-wide consent. Each developer still signs in to create a personal connection.

Grant the authorized developers or their group inference access at `$accountId`. The [DEV lab](../demos/apim-isolation/obo-access.sh) used a custom role with the single data action `Microsoft.CognitiveServices/accounts/OpenAI/responses/write`. Review [available permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/ai-machine-learning) before assigning a broader built-in role. These permissions also let users call Foundry from other authorized clients where networking permits it. Choose managed identities if users must have no direct model permission.

**3. Protect three distinct application credentials.** Generate separate secrets for the Git client, Foundry web client and platform API. Store the values in Key Vault. The deployment parameters contain only references.

| Parameter | Reader and rotation |
| --- | --- |
| `gitClientSecret`, `foundryClientSecret` | Use the sample's ARM `reference.keyVault.id` and `reference.secretName`. Enable [template deployment](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/key-vault-parameter) on the client secret vaults and authorize the deployment principal. Redeploy the providers after rotating a client secret. |
| `foundrySecretId` | Set `value` to the **versionless** platform API secret URI, for example `https://contoso-obo.vault.azure.net/secrets/remote-ahp-foundry-api`. APIM's system identity reads it through the secret named value `ahp-foundry-secret`. This field takes a URI, never a credential value. |

Before deploying the policies, allow APIM's **system-assigned identity** to reach the runtime vault and read the API secret. For a dedicated RBAC vault, assign **Key Vault Secrets User** there. For access policies, permit secret **Get** and **List**. Keep unrelated secrets outside this scope. Check the [Key Vault network and refresh requirements](https://learn.microsoft.com/en-us/azure/api-management/api-management-howto-properties). When rotating this secret, refresh the named value or allow up to four hours for automatic refresh. Verify a successful exchange before retiring the old credential.

Continue with [policy deployment](#deploy-and-verify-the-gateway). The gateway creates `remote-ahp-foundry` separately from `remote-ahp-git`. On each permitted request, [APIM checks](../infra/enterprise/policies/verify-delegation.inc) the platform token's tenant, audience, version, OAuth client, scope and owner. It then exchanges that token for `https://cognitiveservices.azure.com/.default`. The [webhook](../infra/enterprise/policies/inference.xml) instructs the ACA proxy to remove `api-key` and replace `Authorization` for this request only. The prompt and model output bypass APIM.

### Dedicated managed identities

Use [example-foundry.json](../infra/enterprise/example-foundry.json). Omit the four delegated application and credential fields. In the following excerpt from `parameters`, the keys in `foundryIdentities.value` are the developers' **object IDs in the gateway tenant**. The values are names of user-assigned managed identities in the sandbox group's resource group.

```json
{
  "foundryIdentities": {
    "value": {
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa": "mi-contoso-alex",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": "mi-contoso-bo"
    }
  }
}
```

Use lowercase object IDs. The adapter accepts up to eight mapped developers, subject to the 4,096-character encoded APIM named value limit. Use a different identity for each owner and never repurpose it. Unmapped developers keep Git only.

After creating the resource group in [platform step 1](enterprise.md#1-prepare-the-dedicated-resources), substitute the following foundation command. Preserve any private environment parameters. The operator needs role assignment permissions on the Foundry account. Preflight expects **Cognitive Services OpenAI User** directly on that account for each model identity.

```sh
owners=$(jq -ce '.parameters.foundryIdentities.value' "$config")
az deployment group create -g "$rg" -n ahp-foundation \
  --template-file infra/enterprise/foundation.bicep \
  --parameters sandboxGroupName="$group" operatorObjectId="$publisher" foundryIdentities="$owners" \
  --query properties.outputs.foundryPrincipals.value -o json

az deployment group show -g "$rg" -n ahp-foundation \
  --query properties.outputs.foundryPrincipals.value -o json |
  jq -r '.[]' | while read -r principal; do
    az role assignment create --assignee-object-id "$principal" \
      --assignee-principal-type ServicePrincipal \
      --role 'Cognitive Services OpenAI User' --scope "$accountId"
  done
```

Continue with the [gateway, image and three base applications](enterprise.md#1-prepare-the-dedicated-resources). Keep the owner map identical in the foundation and gateway deployments. The ACA proxy will obtain the mapped identity's token without an APIM inference webhook or a personal Foundry connection.

### Deploy and verify the gateway

Complete the same parameter file with your real application IDs, repository URL, private disk ID and credential references. Run [preflight and deployment](enterprise.md#4-check-and-deploy-the-policies). Preflight checks the attached identities, account and OpenAI deployment. For managed identities it also checks the account roles. For delegation it checks the application manifests and service principals. Verify user consent, effective roles, Key Vault access and Conditional Access with an actual test user. Remove the temporary publisher assignment as described in the platform guide.

**Network boundary.** The proxy permits HTTPS POST to the approved account's Responses path, removes `api-key` and replaces `Authorization` outside the guest. The image uses the ACA proxy CA at `/usr/local/share/ca-certificates/adc-proxy-ca.crt` through `NODE_EXTRA_CA_CERTS`. Keep TLS validation enabled. The deployment name is in the POST body, outside the webhook's view. A process could request another deployment accessible through the same path. Use a dedicated account with only permitted deployments when you need that boundary.

**Lifetime.** Any process in the sandbox can incur charges once the route is installed during checkout. Closing Git, letting the Git grant expire or disconnecting the editor leaves that route available. Deleting the sandbox ends its access. Keep credentials out of the guest, sandbox group secret store, traces and logs.

**Interactive renewal.** Before sending a delegated chat turn, both VS Code editions check the current plan and personal connection through the gateway. The [status check](delegated-inference.md#checking-credentials-before-a-turn) allows renewal to take longer than the ACA webhook. It performs no model inference. Budget for the additional requests. Long-running tasks can make subsequent requests outside this editor check.

**Latency.** The delegated inference callback has a ten-second timeout and denies on failure. ACA accepted `timeoutMs: 10000` and a synthetic callback delayed seven seconds succeeded. This test measured the callback budget only. Measure cold starts and refresh latency with your tenant's policies. Never replay an ambiguous model POST automatically.

## Try it from VS Code

1. Use the [Managed setup](../extensions/vscode/docs/sandboxes.md#managed-mode) for either edition. Open **Sandboxes... → Connect Managed Git...** and approve your Git connection.
2. For delegated inference, choose **Connect Managed Foundry...**. Sign in with the same work account and return to **Check connection**. If prompted, follow the [confirmation instructions](../extensions/vscode/docs/sandboxes.md#optional-foundry-sign-in). A managed identity requires no Foundry sign-in.
3. Choose **Create Managed Sandbox...**. Creation checks the required connections before provisioning. Review the Foundry account, deployment and identity. Direct Mode settings cannot override them.
4. In Agents, select **Copilot CLI** and the approved model. In [Insiders](../extensions/vscode/docs/insiders.md), review the two bring-your-own-model settings in the current profile. Ask for a short reply without tools.
5. Disconnect and reconnect using the saved workspace. Confirm the host key is reused and a second prompt works with Git closed. If a personal connection is stale or belongs to the wrong user, run **Connect Managed Foundry...** again. Delete the test workspace when finished.

## Report token usage by developer

Both paths use [Foundry request diagnostics](https://learn.microsoft.com/en-us/azure/foundry/how-to/diagnostic-logging?view=foundry). For delegated access, use [the user query and workbook](delegated-usage.md) after step 1. For managed identities, steps 2–4 match `callerObjectId` to the dedicated principal for each owner. Multiple workspaces for one owner share that identity.

1. Reuse an existing `RequestResponse` export to `AzureDiagnostics` or deploy [the optional setting](../infra/enterprise/usage.bicep) in the Foundry resource group. Exporting the whole account can incur charges and expose sensitive metadata. Restrict access to diagnostics and generated artifacts.

```sh
workspaceId="<Log Analytics workspace ARM resource ID>"
az deployment group create -g "$foundryRg" -n ahp-usage \
  --template-file infra/enterprise/usage.bicep \
  --parameters foundryAccount="$foundry" logAnalyticsWorkspaceId="$workspaceId"
```

2. Generate the [query](../infra/enterprise/usage.kql) from the foundation output. Use the identity’s **principal ID**, separate from its client ID and ARM resource ID. With an existing group, replace the first command in the pipeline with `node infra/enterprise/preflight.mts "$rg" "$config" | jq -e '.foundryPrincipals'`. Keep a dated mapping for each change so historical usage remains attributable.

```sh
umask 077
mkdir -p tests/results
az deployment group show -g "$rg" -n ahp-foundation \
  --query properties.outputs.foundryPrincipals.value -o json |
  node infra/enterprise/usage.mts "$accountId" > tests/results/managed-foundry.kql
```

3. Run the generated KQL in the workspace’s **Logs** view, or use the command below. The query covers the last 24 hours.

```sh
workspaceCustomerId=$(az monitor log-analytics workspace show --ids "$workspaceId" --query customerId -o tsv)
az monitor log-analytics query --workspace "$workspaceCustomerId" \
  --analytics-query "$(cat tests/results/managed-foundry.kql)" --timespan P1D -o table
```

4. For a reusable report, generate a workbook with **Tokens per developer** and **Usage by managed identity and deployment**. In Azure Monitor, open **Workbooks → New → Advanced Editor**, paste the generated [workbook JSON](https://learn.microsoft.com/en-us/entra/identity/monitoring-health/howto-use-workbooks) and apply it. Save only where viewers are authorized to see the owner map. Regenerate after identity changes.

```sh
az deployment group show -g "$rg" -n ahp-foundation \
  --query properties.outputs.foundryPrincipals.value -o json |
  node infra/enterprise/usage.mts "$accountId" --workbook "$workspaceId" > tests/results/managed-foundry.workbook.json
```

| Result | How to interpret it |
| --- | --- |
| `DeveloperObjectId`, `Caller`, `Deployment` | Attributed user, reported caller ID and model deployment |
| `InputTokens`, `OutputTokens`, `TotalTokens` | Counts for qualifying requests. Input already includes cached tokens. |
| `UsageRecords`, `CountedRequests` | Compare observed records with requests included in totals. Identical correlated copies count once. |
| `ConflictingRequests`, `MissingCorrelation` | Contradictory versions or missing request IDs. Conflicts are detected before filtering. |
| `IncompleteRecords`, `FailedOrUnknownStatus`, `MissingOrUnmappedCaller`, `MissingDeployment` | Missing or invalid counts, status other than HTTP 200, unknown owner or missing deployment. These exclusions can overlap. |

Use `--deployment <name>` and repeat `--user <developer-object-id>` to narrow either report. Review the unfiltered view for records without those fields. These are operational estimates. A turn can produce several requests and background activity can consume tokens. Reconcile with account totals before allocating costs.

## Acceptance test

Create one workspace for each of two developers. Verify the route, owner and lack of direct guest access to group credentials. Run a short turn each, close Git access and confirm Git is denied. Reconnect, repeat the model test and check that the [usage report](#report-token-usage-by-developer) shows the correct users with nonzero counts. Test stale plans in a disposable deployment.

For delegation, verify that signing in as the other developer fails. Exercise credential renewal after expiry and confirm removing one person's connection denies their next request while the other account still works. The [DEV experiment](delegated-inference.md) describes the separate lab checks. For managed identities, verify that an unmapped user gets no model route.

## Remove access

Revoke Git grants and remove active workspaces. Follow [Managed offboarding](enterprise.md#before-onboarding-a-team) for Git and provisioning access.

- **Delegated users.** Delete the user's `dev-<object-id>` connection under `remote-ahp-foundry`. Review both consent grants, app assignments and account roles. A scoped revocation cannot cancel a request already in flight. Before switching a gateway away from delegation, retire its Foundry operations, provider and credentials. Incremental Bicep deployment can leave them in place.
- **Managed identities.** Remove the model role assignment and retire the dedicated identity after the group and gateway stop referencing it. Preserve the historical mapping for diagnostics.
