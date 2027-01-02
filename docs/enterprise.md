# Managed Mode on Azure

**Who is this for?** A platform team runs a shared Azure Container Apps (ACA) sandbox group. Developers create workspaces, reconnect and use Git as themselves. The team deploys Azure API Management (APIM) policies in its own subscription. There is no Remote AHP cloud service to host.

The published 0.13.0 extension defaults to ACA Managed Mode. New profiles built from this checkout default to [OpenShell](../infra/openshell/README.md). Existing ACA gateway setups retain Managed Mode. The [0.11.x release](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.11.1/extensions/vscode/docs/sandboxes.md#enterprise-mode) introduced the Azure implementation as Enterprise Mode. Existing installations keep the same `/enterprise` API route and [infrastructure files](../infra/enterprise/). Optional [Copilot CLI inference](managed-foundry.md) requires version 0.13.0 or later, updated gateway policies and a verified image.

[Developer walkthrough](../extensions/vscode/docs/sandboxes.md#managed-mode) · [Platform setup](#platform-setup) · [Provider interfaces](architecture.md#sandbox-providers) · [0.11.0 DEV results](#what-the-dev-test-covered) · [Acceptance checks](#before-onboarding-a-team)

| Decision | Managed Mode | Direct Mode |
| --- | --- | --- |
| Who creates the ACA sandbox? | APIM uses its system identity on a dedicated group. | The developer calls ACA. |
| What is in the sandbox? | An approved private disk and Azure Repos checkout. | A developer-selected project and dev container. |
| Where does Git run? | Inside the sandbox as `acadev`. It clones the approved repository’s default branch. | In the dev container. The private developer checkout transfers a pinned revision through the workstation. |
| Who authorizes later Git operations? | The developer opens a short window. Credential Manager supplies their delegated access. | The built-in developer checkout is one-time. |
| Who can call Foundry? | The platform can enable [delegated user access or a dedicated managed identity per owner](managed-foundry.md). Git-only is also supported. | The developer selects a permitted group identity and account. |
| What changes on reconnect? | The bridge requests a current ingress token and reuses the saved host key. Git permissions stay unchanged. | The same two credentials are used. No new Git checkout occurs. |

**Keep developers’ Direct Mode permissions off the shared group.** Entra assignments, Azure RBAC, APIM policies and egress controls enforce isolation. A developer with direct management rights could bypass ownership checks. Setting `sandboxes.allowDirect` to `false` disables new Direct workspaces in the editor only.

## How it works

```mermaid
flowchart TB
    user["Developer in VS Code"] -->|"Sandbox.Use + developer role"| api["APIM provisioning API"]
    api -->|"System identity"| group["Dedicated ACA group"]
    group --> sandbox["Sandbox with private disk"]
    sandbox --> work["Git and Agent Host · /workspace"]
    work -->|"Git HTTPS"| proxy["ACA egress proxy"]
    proxy -->|"Request metadata + proxy identity"| hook["APIM egress webhook"]
    hook -->|"Check active grant and owner"| group
    hook -->|"Get delegated access"| cm["Credential Manager"]
    cm -->|"Refresh when permitted"| entra["Microsoft Entra ID"]
    hook -->|"Allow with bearer or deny"| proxy
    proxy -->|"Repository data"| repo["Approved Azure Repos repository"]
```

1. **Identify the developer.** Azure CLI or the editor requests a delegated provisioning token. [APIM validates](../infra/enterprise/policies/common.xml) issuer, tenant, audience, client, scope and user role. It derives the owner from the signed object ID. The API accepts no caller-supplied owner, shell command, resource URL or sandbox manifest.
2. **Authorize Git.** The first use opens a separate browser flow. [Enrollment](../infra/enterprise/policies/connection.xml) creates a personal connection named `dev-<object-id>` under `remote-ahp-git`. The APIM identity alone receives the connection access policy. The editor receives a login link and status. If required it sends the one-time consent code back to APIM. [Credential Manager](https://learn.microsoft.com/en-us/azure/api-management/credentials-overview) handles OAuth token storage and refresh. A revoked grant, policy change or failed refresh may require the developer to sign in again.
3. **Create the workspace.** The [client](../packages/aca-provisioning/src/managed.ts) journals a random request ID before the billable POST. The [gateway](../infra/enterprise/policies/workspace.xml) fixes the disk, group and lifetime, disables guest access to all attached identities and starts with no ports and denied egress. The trusted labels record tenant, owner and request ID. APIM checks these and the disk against ACA on subsequent operations. The request ID allows recovery if the create response is lost. It is not an authorization credential.
4. **Clone inside ACA.** [APIM](../infra/enterprise/policies/sandbox.xml) grants up to 15 minutes of read access and runs the fixed checkout helper. Each permitted Git HTTP request triggers an [ACA egress webhook](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress/webhook). APIM verifies the proxy identity, group, sandbox, current rules, path, method, access level and deadline. The [identity check](../infra/enterprise/policies/verify-git.xml) asks the configured Azure DevOps organization for `_apis/connectionData` with the delegated token. The signed-in and effective users must agree on both ID and Entra descriptor. APIM then looks up that [Azure DevOps Graph user](https://learn.microsoft.com/en-us/rest/api/azure/devops/graph/users/get?view=azure-devops-rest-7.1) and matches the tenant and object ID to the sandbox owner. Any mismatch or missing mapping denies access.
5. **Connect.** After checkout the gateway closes Git access and verifies the resulting egress policy. An approved Foundry route stays open. The extension generates a random 256-bit host key and sends only its SHA-256 verifier to APIM. The image starts a local Agent Host and a separate gate. Only the developer’s Entra tenant and object ID are admitted on port 8080. The client validates the resulting assignment before saving the key in Secret Storage. The normal [bridge](architecture.md#before-the-first-connection) connects directly to ACA. APIM carries neither AHP messages nor Git packfiles.
6. **Optional inference.** The bridge registers the approved model for Copilot CLI. The ACA egress proxy sends prompts directly to Foundry. With a dedicated managed identity, the proxy obtains the model token itself. With [delegated access](delegated-inference.md), it sends request metadata to a separate APIM webhook. APIM verifies the live sandbox and owner, retrieves the owner's platform token from Credential Manager and exchanges it for a Foundry token. The proxy applies it outside the sandbox. Neither path depends on an open Git grant.

**Where can the Git credential be seen?** The trusted APIM gateway and ACA egress proxy handle the access token in memory. The proxy sets the Authorization header only on the approved upstream request. No developer Git token is placed in the sandbox group secret store, guest environment, Git remote, extension settings or workspace journal. The OAuth application's own secret is separate from each user's Git credential.

## Platform setup

Run the commands from the repository root on a trusted operator machine. Use Node.js 24, npm, jq, Azure CLI with Bicep and a subscription in Azure public cloud. These commands create billable resources. The operator needs rights to deploy resources, create custom roles and assignments, read the relevant Entra application and service principal metadata and use the selected vault for deployment. A tenant administrator can perform the directory steps separately.

### 1. Prepare the dedicated resources

**Choose one profile before creating the group.** Use the same private parameter file throughout setup. Drain existing workspaces before changing the group's identities or switching authentication paths.

| Profile | Foundation in step 1 | Extra setup before step 4 |
| --- | --- | --- |
| [Git only](../infra/enterprise/example.json) | Run the commands below. | None |
| [Delegated Foundry](../infra/enterprise/example-delegated.json) | Same as Git only. Only the webhook identity attaches to the group. | [Two additional Entra applications, separate credentials, consent and developer access to Foundry](managed-foundry.md#delegated-user-access) |
| [Managed identity for Foundry](../infra/enterprise/example-foundry.json) | Substitute the [owner map foundation command](managed-foundry.md#dedicated-managed-identities) after creating the resource group. | Grant each model identity access on the Foundry account. |

Use one resource group for the gateway, sandbox group and user-assigned identities. Choose an available ACA Sandboxes region. The extension reads it from the profile. Example shell variables below assume a fresh group, a human image publisher and a globally available gateway name.

```sh
az account set --subscription "<subscription-id>"
rg=rg-ahp-enterprise
region=eastus2
group=ahp-team
gateway="<unique-apim-name>"
publisher=$(az ad signed-in-user show --query id -o tsv)
az group create --name "$rg" --location "$region"
az deployment group create -g "$rg" -n ahp-foundation \
  --template-file infra/enterprise/foundation.bicep \
  --parameters sandboxGroupName="$group" operatorObjectId="$publisher"
az deployment group create -g "$rg" -n ahp-gateway \
  --template-file infra/enterprise/gateway.bicep \
  --parameters apimName="$gateway" publisherName="Platform" publisherEmail="<operator-email>"
```

- [Foundation](../infra/enterprise/foundation.bicep) creates a new group, one dedicated identity and an optional temporary image publisher assignment. For an existing group skip this deployment. Verify the group has exactly the dedicated webhook identity plus any configured Foundry identities, a trusted administrative boundary and no other workloads.
- [Gateway](../infra/enterprise/gateway.bicep) creates a public Consumption gateway. Skip it when providing a compatible dedicated APIM instance with a system-assigned identity and working Credential Manager. Anyone able to edit gateway policies can potentially use its privileges. Exclude untrusted policy authors. Disable request and response diagnostics, tracing, body capture and inherited logging of credentials or consent links.
- For **private ingress**, supply the approved managed environment ARM ID as `environmentId` to the foundation and configure its private endpoint, disabled public access, private DNS and workstation route in advance. Add `privateDomain` and `privateIp` to the main parameters. The optional `vnetConnection` is a pre-existing ACA outbound connection. It also routes the webhook through that VNet. Private ACA ingress alone does not make the APIM endpoint private. For internal APIM provide the appropriate gateway tier, DNS and routes for workstations, ACA and the required management, Entra and Azure DevOps endpoints.

### 2. Prepare the private disk

Wait for RBAC to propagate. Keep developers off the group during preparation. Review the pinned [Agent Host artifacts](../packages/aca-provisioning/assets/stage-host.sh) and your organization's terms for operating them.

```sh
npm --prefix packages/aca-provisioning ci --ignore-scripts
npm --prefix packages/aca-provisioning run build
node infra/enterprise/image/build.mts "$rg" "$group"
```

The [builder](../infra/enterprise/image/build.mts) requires an empty group. It starts a temporary ACA sandbox on the `azure-dev` disk, allows pinned Microsoft downloads during staging, closes egress, checks Git, .NET and the bundled Copilot runtime, commits a private disk and removes the builder. Record the ready `diskImageId`. If interrupted, inspect the printed run label and builder ID before removing any orphan. The private disk persists until the operator deletes it.

The image contains Agent Host, its bundled Copilot CLI runtime and an empty `/workspace`. Tools run directly in the sandbox. The image skips project setup commands, Docker and general dependency downloads. Preinstall required dependencies. The builder checks the ACA proxy certificate and the launcher sets `NODE_EXTRA_CA_CERTS` for model requests. Keep TLS verification enabled.

### 3. Configure Entra and Credential Manager

Every profile needs the following three distinct, single-tenant registrations with service principals. Use lowercase application IDs. The operator configures directory permissions and consent separately from Bicep.

| Parameter | Configuration |
| --- | --- |
| `provisioningAppId` | Set the API identifier to `api://<application-id>` and request v1 access tokens. Expose delegated scope `Sandbox.Use`. Create a user app role with value `Sandbox.Developer`. Require assignment on the enterprise application and assign approved users or groups to this role. Preauthorize Azure CLI (`04b07795-8ddb-461a-bbee-02f9e1bf7b46`) for the scope. |
| `webhookAppId` | Set `api://<application-id>` and v1 tokens. The dedicated egress identity needs to request this audience. If the API requires assignment, assign only that identity the appropriate application role. The hook checks its exact client and principal IDs. Do not reuse this identity on a VM or another group. |
| `gitClientId` | Confidential web application with delegated [Azure DevOps](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/entra-oauth?view=azure-devops) `user_impersonation` permission and the [Credential Manager callback](https://learn.microsoft.com/en-us/azure/api-management/credentials-configure-common-providers) `https://authorization-manager.consent.azure-apim.net/redirect/apim/<apim-name>`. Create a client secret and store it in Key Vault. Apply organizational consent policy. |

The default public client is Azure CLI. For **VS Code Microsoft sign-in**, also set `editorClientId` to your approved [public client](../extensions/vscode/docs/setup.md#microsoft-sign-in). Preauthorize that client for `Sandbox.Use` and allow delegated ACA ingress access. Users need the approved repository permissions. Keep the Azure DevOps organization in the same Entra tenant.

For **delegated inference**, complete [the two additional registrations and Key Vault setup](managed-foundry.md#delegated-user-access) now. Git and Foundry have separate consent, connection and offboarding steps. The same developer signs into both. The dedicated managed identity path skips this additional sign-in.

### 4. Check and deploy the policies

Complete the parameter file selected in [step 1](#1-prepare-the-dedicated-resources) at `$HOME/ahp-enterprise.parameters.json`. Replace every sample value. Use an exact HTTPS Azure Repos clone URL with simple alphanumeric, underscore, dot and hyphen segments. Spaces, escaped paths, credentials, query strings and branch selectors are unsupported.

Supply `gitClientSecret` and, for delegation, `foundryClientSecret` as distinct [ARM Key Vault references](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/key-vault-parameter). Enable ARM template deployment on each client secret vault and allow the deployment principal `Microsoft.KeyVault/vaults/deploy/action` and the required network access. Delegation also requires a separate versionless secret URI for the platform API, read by APIM at runtime.

```sh
config="$HOME/ahp-enterprise.parameters.json"
node infra/enterprise/preflight.mts --offline "$config"
node infra/enterprise/preflight.mts "$rg" "$config"
az deployment group create -g "$rg" -n ahp-enterprise \
  --template-file infra/enterprise/main.bicep --parameters @"$config" \
  --query properties.outputs
```

[Preflight](../infra/enterprise/preflight.mts) reads the active subscription, gateway, client secret vault metadata, group, identities, disk, application registrations and sandbox inventory. It checks the selected model configuration when present. It cannot prove inherited RBAC, user consent, network reachability, secret contents or APIM's ability to fetch the delegated API credential. Verify these separately. Drain the group before changing the profile.

[Main](../infra/enterprise/main.bicep) configures the `remote-ahp-git` provider, named values, provisioning and webhook APIs and APIM's system identity roles. Delegation also creates the `remote-ahp-foundry` provider, enrollment operations under `/enterprise/foundry` and the `/enterprise-hooks/foundry` decision endpoint. APIM receives SandboxGroup Data Owner on the group and connection management on each dedicated provider.

The gateway creates a personal connection and authorizes its own identity to read that connection. In DEV, Azure checked `accessPolicies/write` for this step, rejected that literal in a custom role and denied enrollment with the [catalogued permission](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/integration) alone. The template grants `authorizations/*/write` at each dedicated provider only. This includes writes to other matching child resources, including future ones. Keep unrelated connections out of these providers and never assign this role at service or resource group scope.

Remove the temporary publisher assignment **after preflight and deployment**. For a fresh foundation, inspect the exact assignment before deleting it.

```sh
assignment=$(az deployment group show -g "$rg" -n ahp-foundation \
  --query properties.outputs.publisherAssignment.value -o tsv)
az role assignment delete --ids "$assignment"
```

Review inherited roles separately. Share the deployment outputs `endpoint`, `applicationId` and `tenantId` with developers, plus the approved public client ID if applicable. Use the [VS Code walkthrough](../extensions/vscode/docs/sandboxes.md#managed-mode).

## What the DEV test covered

Two Entra users signed in with separate Azure CLI profiles and approved individual Azure DevOps connections. Each ran the packaged 0.11.0 Marketplace edition in a separate VS Code desktop profile. Both sandboxes shared one group and cloned the same private repository inside ACA. Both clients negotiated AHP again after restarting VS Code. Each retrieved its saved key from Secret Storage with zero host key prompts.

**Isolation.** Each user could retrieve, recover and delete their own workspace. Even with the other workspace’s exact sandbox and request IDs, both users were denied lookup, recovery, Git grants, revocation and deletion. The other owner’s ingress rejected each user. The ordinary developer also received a denial from the ACA management endpoint. The first account had additional operator rights for inspection. Group administrators remain trusted.

**Account matching.** One developer’s global Azure DevOps profile ID differed from their organization user ID. Using the organization’s authenticated and effective identities resolved the mismatch without weakening the Entra owner check. The gateway depends on a preview API. Repeat this test when changing the Azure DevOps organization or identity provider.

**Git after expiry.** The two original Azure DevOps tokens outlasted the first workspaces. We removed the isolation pair and created a fresh workspace per user with the same personal connection. Each new workspace cloned before expiry and stayed running across it. A temporary gateway diagnostic reported issue and expiry timestamps without returning credentials. The test compared the gateway clock with each original expiry before opening read access. Both connections later reported new issue and expiry times. Neither user had to authorize Git again.

| Check inside each sandbox | Result for both developers |
| --- | --- |
| Read after checkout with the access window closed | Denied |
| Push during a read-only window after expiry | Denied |
| Pull after expiry | Retrieved the exact commit added after checkout |
| Push during a write window | Azure Repos recorded the expected developer in `pushedBy.id` on a disposable branch |
| Read after revocation | Denied |
| Reconnect after renewal | Saved host key accepted without a prompt |

The test operator triggered Git commands as `acadev` inside each sandbox, with credential helpers disabled. Git used the ACA proxy. The group secret inventory was empty before and after the test. We checked renewed timestamps and server-side push attribution. Only the [earlier Git fixture](../demos/apim-isolation/webhook.md) inspected the token on individual Git requests. The DEV runs used Entra-protected public ingress. Validate your own private routing, tenant policies and branch protections separately.

These Git and reconnect results predate Managed inference. See the separate [delegated inference experiment](delegated-inference.md) and validate the actual image, model call and [two-owner usage report](managed-foundry.md#acceptance-test) on your gateway.

## Before onboarding a team

Test a disposable repository and two actual authorized developers on a separate deployment. The local tests use fake Azure responses and local Git. They cannot establish that APIM accepts every policy, that your tenant allows consent, or that your private route works.

1. Confirm each developer can enroll only as themselves. Check that a different browser account fails. Verify direct group management and access to other users' workspaces are denied.
2. Create one sandbox per developer. Verify only the owner can connect, grant, revoke and delete. Verify the correct repository, no embedded Git credentials and no port other than the expected Entra-protected 8080.
3. Check that fetch and push fail while closed. Grant read and verify fetch but no push. Grant read/write, push a disposable branch, revoke and retry. Verify expiration and revocation on new requests and confirm the authenticated identity in Azure DevOps. Test access after the original OAuth access token expires using the same connection and a fresh grant. With a one-hour sandbox, this may require a second workspace.
4. Exercise disconnect, editor restart, reconnect and interrupted creation. Check the original host key is reused without a prompt. Verify deletion and inventory in ACA. If recovery cannot prove ownership or absence, inspect the tenant, owner and request labels as an operator. Never replay an uncertain create automatically.
5. Delete each disposable branch with its creator’s account before clearing the test profiles. Verify the branch tip and original default branch first. In DEV, Azure Repos allowed the creator to delete a branch but denied the other account with `forcePushRequired`. Keep repository permissions unchanged.

**Operational limits.** The platform requests two vCPUs and 4 GiB per sandbox with a one-hour auto-delete request. Plan quotas and cost controls. A Git window authorizes every process in that sandbox for the repository. It cannot limit the branch, content or number of pushes. Enforce branch policies and repository permissions in Azure DevOps. LFS, submodules and redirects to other URLs are outside the policy. A revoke cannot recall a request already in flight.

**Cost and availability.** APIM handles provisioning and each matching Git request, with a five-second Git webhook timeout. Delegated inference adds a separate decision for each matching Responses POST, with a ten-second timeout. Both deny on timeout. Allow for the editor’s [credential checks before a turn](delegated-inference.md#checking-credentials-before-a-turn) as well. Measure cold starts and token renewal under load. Git packfiles and model content bypass APIM. Closing Git access leaves inference available. Disconnecting leaves the sandbox and its permissions in place.

**Offboarding.** Revoke active Git grants, remove workspaces and [remove model access](managed-foundry.md#remove-access). Delete the user's `dev-<object-id>` connection under `remote-ahp-git`, remove their provisioning role assignment and review consent. Deleting a sandbox leaves personal connections intact. Rotate OAuth client secrets in Key Vault and redeploy the providers before expiry. Audit access to APIM policy editing, traces, managed identities and group management.
