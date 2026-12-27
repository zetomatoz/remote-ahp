# Private Azure Repos through an external access provider

**Design proposal · 24 December 2026 · Baseline [Remote AHP 0.10.0](architecture.md#private-azure-repos-checkout)**

**Implementation update.** The shared group option shipped in 0.11.0 as Enterprise Mode. See [Managed Mode on Azure](enterprise.md) for the current deployment, [provider contracts](architecture.md#sandbox-providers) and tenant acceptance tests. The comparisons below describe earlier design work.

**Decision to pilot.** Keep Azure CLI sign-in. With a group per developer, start with **Option A**. Alex creates a sandbox directly through Azure Container Apps (ACA) and separately approves its access to Azure Repos. With **one group shared by several developers**, put an existing company provisioning system in charge of all sandbox management. Keep the same registration and approval checks. Disable delegated Git access if another developer can take over Alex’s sandbox or use its credentials.

**What Alex sees.** Choose `Payments` in VS Code, confirm the account and approve checkout. Git fetches the selected revision inside Azure. Close read access before running project code. After handoff, Alex can disconnect while the agent edits, tests and commits. Reconnecting with the saved Agent Host key leaves Git closed. Publishing to a private fork needs separate approval.

**Direct Mode.** The [0.10.0 relay](../packages/aca-provisioning/src/azureRepos.ts) keeps the Azure DevOps token on the workstation and streams one approved revision through it. In Managed Mode, APIM authorizes clone, pull and push. Repository data travels from Azure Repos through ACA egress to the sandbox. The return path carries pushes. The remote MCP path remains a proposal. The company supplies the access provider and any gateway, policy and storage it needs. Remote AHP would run no cloud service.

**Earlier DEV test.** The [Agent Host and Git prototype](../demos/apim-isolation/agent-host.md) provisioned a prebuilt workspace through APIM using a developer's Azure CLI sign-in. VS Code reconnected after a full restart without another key prompt. Git in the sandbox cloned, pulled and pushed a scratch branch to an isolated test server. That version used a fixed group secret and sent Git through APIM.

**Git with the egress webhook verified in DEV.** In the [Credential Manager lab](../demos/apim-isolation/webhook.md), Git pulled and pushed after the original Entra token expired. The test server verified a different token for the same developer. ACA used a managed identity to ask APIM for a decision on each matching Git HTTP request. Git objects stayed off the workstation and the gateway. The operator still used the workstation to trigger the commands. The client and fixture groups both had empty secret stores. The trusted ACA proxy necessarily handled the access token in memory.

**Azure Repos follow-up.** The [0.11.0 DEV run](enterprise.md#what-the-dev-test-covered) used two real Entra users in one group and a private Azure Repos repository. Production roles, branch protection, private networking and each organization’s consent policies still require validation.

[DEV findings](#what-the-dev-test-established) · [Option A](#register-and-confirm) · [Shared groups](#isolation-in-a-shared-sandbox-group) · [Options B and C](#other-ways-to-record-a-registration) · [Two-developer tests](#two-developer-acceptance-tests)

## Who owns access

```mermaid
flowchart TB
    App["Alex uses Remote AHP"] -->|"Approve checkout of Payments"| Platform["Company access provider"]
    Platform -->|"Bind Alex to S42 and set a deadline"| Grant["Protected grant store"]
    Platform -->|"Verify isolation and policy"| VM["Sandbox S42 runs Git"]
    VM -->|"HTTPS without a user token"| Proxy["ACA egress proxy"]
    Proxy <-->|"Check each request"| Gate["Company gateway · APIM"]
    Gate -.->|"Read grant for S42"| Grant
    Proxy <-->|"Git data over HTTPS"| Repos["Azure Repos"]
```

The platform team chooses the access provider. It owns developer authorization, credentials, egress policies and revocation. Azure API Management (APIM) is one candidate. A trusted company CLI can call an existing gateway. A CLI alone cannot guarantee cleanup or renewal after the laptop disconnects. Local folders, public Git and prepared workspaces need no private Git provider.

| Question | Evidence the provider needs |
| --- | --- |
| Who created the sandbox? | ACA’s own record or a trusted observer of the successful creation. Leave `createdBy` unknown when neither exists. |
| Who approved Git access? | A verified developer session and an approval for this sandbox, repository, operation and deadline. Record `approvedBy`. |
| Who can actually exercise it? | Every process in the sandbox and anyone able to control it. Verify isolation before issuing a grant and throughout its lifetime. |

### What the DEV test established

On 24 December 2026 we created one temporary East US 2 sandbox under an Azure CLI user in an existing group. We obtained the user’s tenant-local object ID from Microsoft Graph and omitted it from the create payload. We inspected the raw HTTP bodies and headers before deserialization with [SDK 2.0.0-beta.2](../packages/aca-provisioning/package.json) and data-plane API `2026-09-01-preview`.

| Check | Observation |
| --- | --- |
| Create `201`, get by ID `200`, list by unique label `200` | Sandbox ID and `createdAt` were present. The creator’s object ID, sign-in name and a `createdBy` field were absent. The returned `identitySettings` described workload identity configuration. |
| Group diagnostics and Activity Log | The group offered basic metrics only. The two-hour Activity Log check at group scope found no matching sandbox ID or create operation. |
| Cleanup | Delete returned `204`. The label disappeared and get by ID returned `404 SandboxNotFound`. |

[ARM `systemData.createdBy`](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/sandbox-groups/get?view=rest-resource-manager-containerapps-2026-07-01) identifies the **group** creator. Individual sandboxes use the [ACA data plane](https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview). [Resource-group Event Grid events](https://learn.microsoft.com/en-us/azure/event-grid/event-schema-resource-groups) exclude data-plane calls. [ACA telemetry](https://sandboxes.azure.com/docs/sandboxes/telemetry) documents workload and network signals. We found no supported per-sandbox creator lookup. The test did not examine Microsoft’s internal audit records. Microsoft’s [GA announcement](https://techcommunity.microsoft.com/blog/appsonazureblog/azure-container-apps-sandboxes-now-generally-available/4559125) lists group auditing and policy enforcement as future work.

### Could ACA hold the association?

- **[Labels](https://sandboxes.azure.com/docs/sandboxes/sandbox/labels)** can carry a random registration ID. Callers can copy a label. Use it to correlate operations only.
- **[Group secrets](https://sandboxes.azure.com/docs/sandboxes/secrets)** can carry a value established by a trusted writer. Storing an object ID proves nothing about who created the sandbox. Principals with secret write, reveal or policy rights can change, read or reuse a value.
- **[Ingress](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth)** checks visitors and strips their sign-in credential. Remote AHP already [restricts port 8080](../packages/aca-provisioning/src/policy.ts) to the developer’s tenant and object ID. The caller supplies the list and [opens the port after checkout](../packages/aca-provisioning/src/workspace.ts). Check it again before connecting. It cannot authorize the first fetch.
- **[Group identities](https://sandboxes.azure.com/docs/sandboxes/identity) and [connectors](https://sandboxes.azure.com/docs/sandboxes/connectors)** identify workloads or grant access to configured connections. A sandbox opting into a connector does not establish who made the create call.

## Option A — Register a sandbox created through Azure CLI

**Use this when the developer must remain the caller that ACA sees.** Alex signs in with `az login`, selects the approved subscription and starts Remote AHP. The extension sends the create request directly to ACA. APIM verifies who approves the resulting sandbox for Git. It cannot independently attest which user sent the direct request.

### One signed-in account, separate credentials

| Request | Credential and destination | What it establishes |
| --- | --- | --- |
| Check the account and group | Existing Microsoft Graph and Azure Resource Manager calls with their respective CLI tokens | Tenant-local user ID, subscription, group resource ID and validated regional endpoint |
| Reserve and confirm | Separate CLI token for the company API, for example `api://<gateway-app-id>/Sandbox.Register` | Who is requesting the registration and whether that person can use the selected group |
| Create the sandbox | Existing CLI token for `https://management.azuredevcompute.io` sent only to the approved regional ACA endpoint | ACA authorizes Alex with Alex’s existing Azure permissions |
| Read or publish Git data | Alex’s delegated Azure DevOps connection managed by the provider | Azure Repos checks Alex’s repository rights. Git activity can continue within an explicit grant after the laptop disconnects. |

The company exposes a delegated scope on its Entra API and [authorizes Azure CLI as a client](https://learn.microsoft.com/en-us/azure/data-api-builder/concept/security/authenticate-entra#authorize-azure-cli-as-a-client-application). Reuse an approved corporate API where possible. This can require app registration and tenant consent. No app per sandbox is needed. An Azure CLI session can simplify sign-in, but neither a gateway token nor an ACA token grants Azure DevOps access.

The proposed adapter would use [`az account get-access-token`](https://learn.microsoft.com/en-us/cli/azure/account?view=azure-cli-latest#az-account-get-access-token) with `--subscription` and the gateway’s fixed `--scope`. Capture the result privately. The [current CLI helper](../extensions/vscode/src/azureCli.ts) allows a fixed list of resource audiences. Extend it only for a trusted platform configuration. Never accept a token audience, endpoint, executable or connection ID from the workspace.

### Register and confirm

```mermaid
flowchart TB
    User["Alex selects a group and Payments"] -->|"CLI token for the company API"| Reserve["APIM reserves R9 for Alex"]
    Reserve -->|"Public correlation label R9"| Client["Remote AHP"]
    Client -->|"CLI token for ACA"| Create["ACA creates S42 with Git closed"]
    Create -->|"201 with sandbox ID S42"| Confirm["Alex confirms R9 and S42 with APIM"]
    Confirm -->|"APIM reads S42 from ACA"| Check{"Same user, unique match and safe group?"}
    Check -->|"No"| Deny["Keep Git closed"]
    Check -->|"Yes"| Bind["Consume R9 and bind S42 to Alex"]
    Bind -->|"Checkout approval"| Grant["Allow Payments read until expiry"]
```

1. **Pin the account.** Retain the [VS Code adapter’s](../extensions/vscode/src/sandboxes/aca.ts) account checks around token acquisition. Pin the cloud, tenant and subscription and resolve Graph `/me` in that tenant. Compare the expected tenant and object ID with the authenticated identity the provider returns. Abort on a switch. These checks catch mistakes on the laptop. The gateway makes its own authorization decision.
2. **Reserve before creation.** APIM [validates the gateway token](https://learn.microsoft.com/en-us/azure/api-management/validate-azure-ad-token-policy). Check signature, issuer, lifetime, audience, expected tenant, allowed client, delegated scope and user entitlement. In a personal deployment, resolve Alex’s group from trusted configuration and reject any other group. Derive the user from [`tid` and `oid`](https://learn.microsoft.com/en-us/entra/identity-platform/claims-validation). Reject app-only calls here. Azure CLI’s client ID is shared by many tools and cannot prove a request came from Remote AHP. After an authorized preview, bind a fresh random registration ID to Alex, the full group ID, pinned repository and commit, operation, policy version and a short deadline. `R9` is shorthand for a high-entropy value.
3. **Create directly.** Put only the public correlation value in an additional `remote-ahp-registration` label. Keep the existing cleanup label separate. The extension sends the approved request to ACA with ingress closed and no active Git grant. Save the exact `201` result ID immediately. Never present the ACA bearer to the registration API or decode it to infer ownership.
4. **Confirm exactly one sandbox.** Alex authenticates again to the company API, normally through the CLI cache, and confirms `R9` and `S42`. The provider verifies the same user and unexpired reservation. Using its own read permission, it retrieves `S42` from the approved group and checks the label, ID, creation window, effective policy, identities, image, mounts and ports against the approved plan. Reject duplicates, unexpected configuration and any unverified control path. A matching label alone never activates a grant.
5. **Record the approval once.** Consume the pending reservation and create a unique sandbox binding in one transaction. For example, in [Azure Table Storage](https://learn.microsoft.com/en-us/rest/api/storageservices/performing-entity-group-transactions) keep both rows in one group partition, update `R9` with its [ETag](https://learn.microsoft.com/en-us/rest/api/storageservices/update-entity2) and insert the `S42` row only if absent. Only the platform writes these records. Bind the creation timestamp to the ID and reject reuse across recreations. An identical retry returns the existing result. A conflicting ID or developer is denied.
6. **Open only the approved route.** A verified registration can exist with zero active grants. Require trusted approval of the repository, operation and expiry before checkout. For publication, display the fork and write exposure in a provider-controlled confirmation. Recheck the active grant on every request. Revoke it after the operation, independently of the registration.

**Recovery.** Expire pending reservations without opening access. If the creation response is lost, reconcile the exact sandbox with the platform. Never claim the first matching label, blindly retry creation or delete an ambiguous match. If confirmation times out, query status as the same developer. Stop on account changes and reconcile any active grant through the provider. Enforce expiry even if the client never returns.

## Isolation in a shared sandbox group

**A successful registration cannot isolate two developers who both have group-wide management rights.** Suppose Alex registers S42 and Bea registers S43. The gateway can reject Bea’s attempt to select Alex’s Git connection from S43. If Bea can run a command inside S42, the legitimate webhook will identify S42. Even a perfect creator record would let that command use Alex’s open grant.

In DEV we inspected the built-in `Container Apps SandboxGroup Data Owner` definition. Its `Microsoft.App/sandboxGroups/*` permissions cover read, write, delete and action. Those [permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/compute) include command execution, file access, port changes, snapshots, egress changes and secret reveal. The role definition describes capabilities. Check actual direct, inherited and group assignments for each deployment.

| Deployment | Who calls ACA? | Decision |
| --- | --- | --- |
| One group per developer | Alex using Azure CLI | Pilot direct Option A. Isolate group permissions, identities, storage and secrets. Protect the gateway from every guest, including Alex’s own untrusted code. |
| Shared group with direct Data Owner rights for Alex and Bea | Both developers | **Block delegated access.** A second client can bypass extension checks. |
| Shared group managed exclusively by the platform | A trusted platform principal | Recommended shared deployment. Preserve Alex’s Azure CLI identity at the company API and Alex’s delegated identity at Azure Repos. Record the platform as ACA caller. |
| Shared group with direct user creation and enforced restrictions | Each developer | Reconsider only after independent enforcement and two-user testing prove the controls below. We found no documented ACA role condition equivalent to `creator == caller`. |

A custom create-only role would still need to constrain the create payload. A second sandbox can request identity settings, startup code, policy, volumes and connections. Checking S42 once cannot protect it from changes elsewhere in the group. Microsoft’s [role assignment conditions](https://learn.microsoft.com/en-us/azure/role-based-access-control/conditions-overview) do not document a per-sandbox selector. [Private endpoints](https://sandboxes.azure.com/docs/sandboxes/private-endpoints) protect exposed ingress. They do not establish that management traffic must pass through APIM.

### How to operate one group for many developers

**What the [DEV provisioning pilot](../demos/apim-isolation/README.md) established.** APIM Consumption created two workspaces directly from one prebuilt private .NET disk. The two client managed identities had no group roles. APIM wrote the authenticated tenant and owner into labels in a dedicated group with only trusted writers. Both owners reached their own app. In both directions the gateway returned 404 for peer management, ingress returned 403 for peer access and ACA rejected direct creation with copied labels. Each owner could delete its own sandbox. This worked without a provisioning worker or external ownership database. The label approach depends on controlling every writer, and the operator retained privileged access. A sandbox label supplied by a developer in direct Option A still cannot prove ownership or authorize Git.

```mermaid
flowchart TB
    Alex["Alex · Azure CLI"] -->|"Manage S42"| Gate["Company API behind APIM"]
    Bea["Bea · Azure CLI"] -->|"Request access to S42"| Gate
    Gate --> Verify{"Authorized for this operation and sandbox?"}
    Verify -->|"Bea · no"| Deny["Deny before calling ACA"]
    Verify -->|"Alex · yes"| Operator["Trusted platform operator"]
    Operator -->|"Only platform can manage the group"| ACA["Shared ACA sandbox group"]
    ACA -->|"Only the authorized target"| A["S42 · Alex’s workspace"]
```

1. **Make the platform the only operator.** Remove direct developer access to group data operations, including inherited permissions, and restrict role assignment and identity administration. Use a company provisioning job or API with narrowly scoped permissions. The job creates S42 from an approved template and records the returned ID against Alex’s authenticated reservation. Only the platform may attach a returned ID to a reservation. During confirmation, match Alex against that record and reject any client-selected substitution. Reuse Option A’s user sign-in, approval and grant checks.
2. **Authorize every operation.** Check tenant, object ID, full group, sandbox generation and allowed action before read, setup, exec, file transfer, snapshot, resume, port change or deletion. Limit inventory to the caller’s workspaces. Expose task-specific operations. Never proxy arbitrary ACA paths, shell commands or policy documents under platform authority. Developers reach their Agent Host through its own verified Entra allowlist and host key.
3. **Control every way into the group.** Cover regular, batch and restored sandboxes, including creations outside VS Code. Restrict images, volume and snapshot reuse, connector and secret references, inbound ports and outbound policy changes. Separate developer storage. Deny peer traffic and unapproved internal endpoints. Require fresh authorization on restore or recreation.
4. **Protect the webhook identity across the entire group.** [Group identities are available inside guests by default](https://sandboxes.azure.com/docs/sandboxes/identity#control-managed-identity-availability). Reserve a dedicated identity for the ACA proxy and disable its availability in every guest via `identitySettings` with lifecycle `None` in the pinned SDK. Verify the proxy can still use it. Block guest access to the decision endpoint and management credentials. An untrusted caller must never obtain a bearer by submitting a sandbox ID.
5. **Keep platform authority separate.** Use separate permissions for operator actions, registration writes and webhook reads. Restrict policy edits, traces and emergency administration. Revoke affected grants on account removal, policy drift, loss of isolation or deletion. Reconcile abandoned resources without depending on VS Code.

**Check isolation before the first grant.** A dedicated group limits the impact of a mistake to one developer. It still needs a protected proxy, especially when a developer can launch more sandboxes. If any guest can obtain the proxy identity or forge the webhook, keep delegation disabled even for that developer. The shared design reuses enterprise infrastructure. APIM can provision a prepared image and activate a fixed Agent Host through client-driven steps. Dynamic dev container builds and recovery after the client disappears still require separate planning. No hosted Remote AHP component is required.

## Other ways to record a registration

### Option B — Have APIM witness creation on behalf of the developer

In DEV the Microsoft enterprise application `Azure Dev Compute Management` (`09038876-718e-488e-afe0-d9b02234cf6b`) advertised the enabled [delegated permission](https://learn.microsoft.com/en-us/graph/api/resources/permissionscope?view=graph-rest-1.0) `AzureDevCompute.Management.ReadWrite.All`. This is a candidate for a pilot. We did not grant consent or test delegation.

1. The CLI requests a company API token with a separate create scope. APIM validates it and the proposed sandbox configuration.
2. The enterprise application authenticates as a confidential client and exchanges the incoming user assertion through [Entra on-behalf-of](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow) for `https://management.azuredevcompute.io/.default`. Verify delegated consent, Conditional Access and authorization by ACA. The represented user stays Alex. The downstream client becomes the enterprise application.
3. APIM or the trusted company API observes ACA’s successful response and records the exact group, sandbox ID, creation time and user. If storage fails, withhold access and reconcile before retrying. An application-only managed identity would make the platform the ACA caller.

On-behalf-of (OBO) delegation addresses attribution when the exchange succeeds. Alex’s downstream Azure permissions could also allow direct calls outside the gateway. Apply the same isolation tests before sharing a group. Simply forwarding an independent ACA token alongside a gateway login cannot prove both belong to the same person. Treat [Microsoft-owned API tokens as opaque](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens).

### Option C — Use a storage registration

A developer using Entra authentication can create a registration file in Azure Data Lake Storage Gen2. The provider could check [`x-ms-owner`](https://learn.microsoft.com/en-us/rest/api/storageservices/datalakestoragegen2/path/get-properties) against the approved user. Restrict [ownership changes](https://learn.microsoft.com/en-us/azure/storage/blobs/data-lake-storage-access-control#the-owning-user), replacement, renames and replay. This establishes the file owner only. Retain independent approval, exact sandbox verification and isolation. Prefer Option A when a trusted gateway already exists.

## How APIM selects the developer’s connection

A **connection** is Alex’s reusable OAuth sign-in for one service. A **registration** associates Alex’s verified approval with one sandbox. A **grant** lets that sandbox use a connection for a particular operation until a deadline. The example identifiers below are fictional.

| Protected record | Example |
| --- | --- |
| Registration | `R9`, tenant `T1`, `approvedBy = Alex-17`, full group ID, sandbox `S42` and creation timestamp. Direct Option A leaves `createdBy` unknown. |
| Connection | `T1` + `Alex-17` + Azure DevOps Git → `git-84` in Credential Manager |
| Active grant | `R9`, verified `Payments` repository ID and canonical HTTPS path, Git read, approved policy version, expires at 10:00 UTC |
| Another developer | Bea’s `S43` has its own registration. A request from S43 naming Alex or `git-84` is denied. |

Use APIM [`send-request`](https://learn.microsoft.com/en-us/azure/api-management/send-request-policy) with [managed identity](https://learn.microsoft.com/en-us/azure/api-management/authentication-managed-identity-policy) to read the exact binding and grant from protected storage or a company API. Require a unique active match. Authenticate the proxy, map its identity to one allowed group and match the reported sandbox ID. The webhook omits the creation timestamp. Verify the current generation from an authoritative platform record or ACA read and retire deleted IDs. If identity, policy, generation or grant state cannot be established, deny the request.

### Acquire a developer token

1. **Platform setup, once per integration.** Register a company [Microsoft Entra application for Azure DevOps](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/entra-oauth?view=azure-devops). Configure its redirect to APIM, protect the application credential and consent to the minimum delegated permissions the integration needs. Target the Azure DevOps resource `499b84ac-1321-427f-aa17-267ca6975798` for [Git over HTTPS](https://learn.microsoft.com/en-us/azure/devops/repos/git/auth-overview?view=azure-devops). For the built-in provider, test the Azure DevOps resource URI `https://app.vssps.visualstudio.com`. One platform registration can serve many developers.
2. **First use by Alex.** The platform creates a pending [authorization-code connection](https://learn.microsoft.com/en-us/azure/api-management/credentials-process-flow) for Alex and requests its login URL. Open it in Alex’s browser, correlate the return with a short-lived, single-use provisioning session and allow only the registered return address. Alex signs in and satisfies consent and Conditional Access. An existing Microsoft session may simplify this step. Signing in to Azure CLI for ACA cannot give APIM a refresh token.
3. **Code exchange.** Entra returns an authorization code to APIM. APIM exchanges it server-side and stores encrypted access and refresh tokens in Credential Manager. Only the platform holds the connection reference. Keep user credentials out of Remote AHP, ACA group secrets and the guest filesystem.
4. **Verify the account.** Alex can choose another account in the browser. In DEV, one global profile ID differed from the organization’s user ID. The [gateway policy](../infra/enterprise/policies/verify-git.xml) now calls `https://dev.azure.com/{organization}/_apis/connectionData?api-version=7.1-preview.1` with the delegated token. It requires matching IDs and Entra subject descriptors for `authenticatedUser` and `authorizedUser`. It resolves that descriptor to the organization’s [Azure DevOps Graph user](https://learn.microsoft.com/en-us/rest/api/azure/devops/graph/users/get?view=azure-devops-rest-7.1). Require an Entra origin and compare `domain` and `originId` to Alex’s tenant and object ID. Reject missing or mismatched identities. Test guest accounts separately.

**Three separate identities.** A dedicated group identity authenticates the ACA proxy to APIM. APIM’s own identity authorizes access to the connection. Alex’s delegated token is what Azure Repos sees. The [Entra on-behalf-of flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow) requires an incoming user assertion for the middle tier. A managed identity represents an application and cannot stand in for Alex’s sign-in.

### How APIM renews and applies the token

```mermaid
flowchart TB
    Git["Git in S42 requests a fetch"] --> ACA["ACA pauses the outbound request"]
    ACA -->|"Authenticated webhook with request metadata"| Check{"Trusted caller and active read grant for S42?"}
    Check -->|"No"| Deny["Deny the request"]
    Check -->|"Yes"| CM["APIM selects Alex’s connection git-84"]
    CM -->|"Token near expiry"| Entra["Entra checks the refresh grant"]
    Entra -->|"Reauthorization needed"| Deny
    Entra -->|"New token"| Answer["APIM returns a protected header transform"]
    CM -->|"Token still valid"| Answer
    Answer --> Send["ACA adds the bearer outside the guest"]
    Send --> Repo["Azure Repos checks Alex’s rights"]
```

1. **ACA calls the gateway.** A platform-owned [egress webhook](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress/webhook) sends `sandboxId`, `armSandboxGroupResourceId` and the HTTP scheme, host, path and method. Require the group field even though ACA can omit it. Configure `hookRef.authHeaders` with a dedicated proxy identity and the gateway audience. A group identity authenticates the group. Trust the sandbox ID only through the protected webhook path described above. For a private webhook, test `routingMode: Vnet` and private DNS.
2. **APIM checks the request first.** [Validate the Entra token](https://learn.microsoft.com/en-us/azure/api-management/validate-azure-ad-token-policy) and pin the permitted tenant, audience and calling principal to the expected group. Check the sandbox record, grant, time and exact Git route before accessing credentials. Never accept a connection ID or owner from the guest.
3. **APIM selects Alex’s connection.** In [`get-authorization-context`](https://learn.microsoft.com/en-us/azure/api-management/get-authorization-context-policy), fix `provider-id` to the Git provider, derive `authorization-id` from the protected record and use `identity-type="managed"`. The connection’s access policy permits APIM’s managed identity to use it. Restrict APIM contributors, policy editors and tracing privileges because these can expose other users’ credentials.
4. **Credential Manager renews on demand.** It reuses a valid token. When the token expires or approaches expiry, it [exchanges the refresh token with Entra and saves the replacement credentials](https://learn.microsoft.com/en-us/azure/api-management/credentials-overview#when-are-the-access-tokens-refreshed). Invalid consent or an interactive challenge stops access. Ask Alex to reconnect the same account through the provider. No desktop refresh loop is needed.
5. **Only the trusted proxy receives the bearer.** After rechecking that the grant is still valid, APIM returns `Transform` with a literal `Set` for `Authorization: Bearer …` on the protected webhook response. ACA applies it outside the VM and carries the Git data directly to Azure Repos. APIM sees metadata and the token, while the Git pack bypasses APIM. Disable header and body capture, response caching and credential-bearing diagnostics. Use `cacheTtlSeconds: 0` and `failBehavior: Deny`.

**Example with optional ongoing read access.** Alex grants reads for S42 until 10:00 UTC and closes VS Code. A fetch at 09:29 can renew a token due to expire at 09:30. At 10:01 the gateway rejects another fetch even if that new token is valid for another hour. Refresh never extends the permission for S42.

### Gateway costs

The gateway sees a small metadata request and returns a credential-bearing decision. Git pack sizes no longer determine gateway payload sizes. A fetch can still involve several calls, including discovery and one or more upload requests. [Consumption pricing](https://azure.microsoft.com/en-us/pricing/details/api-management/) counts HTTP operations. Measure the number of matching requests, the time added per call and the cost of the required network tier. Avoid enabling decision caching to reduce calls. A cached transform would retain the bearer in ACA and could keep a revoked grant usable. Restrict the hook to exact Git endpoints instead.

### Conditions that could rule this out

- **Compatibility needs a pilot.** Microsoft’s [built-in Entra provider](https://learn.microsoft.com/en-us/azure/api-management/credentials-configure-common-providers) uses v1 endpoints and a resource URL. Prove the Azure DevOps audience, delegated permissions, renewal and [Conditional Access](https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/conditional-access-policies?view=azure-devops) from the real egress locations. For v2 scopes, evaluate a compatible OAuth provider with explicit refresh support. Verify webhook timeouts during renewal and [APIM connection limits](https://learn.microsoft.com/en-us/azure/api-management/credentials-overview#limits).
- **Revocation has limits.** Disable the sandbox grant immediately, then reconcile cancellation, expiry, deletion and interrupted provisioning independently of VS Code. Reject new requests even if a policy still references the hook. In-flight requests may complete. Disconnecting Alex’s reusable connection is a separate action that affects other grants. Neither action erases an already issued bearer. Never switch to another identity or replay an uncertain push.

## Checkout, pull and push

**Checkout.** Preview commit `A` through the provider. Reserve, create and confirm the sandbox with ingress closed. Use trusted bootstrap code and a checkout-only grant. Fetch inside Azure, verify the exact commit and close the read grant before running project-controlled code. If the branch moved, preview it again. Start Agent Host, verify ingress, save the host key in the existing connection flow and confirm the task has started before disconnecting.

The proposed **Pull** and **Push** actions request permission from the provider, invoke Git in the sandbox over the ACA management channel and close the grant. With an approved ongoing grant, Git in the sandbox can also work while the extension is offline.

### What the gateway can enforce

Apply [full inspection and default deny](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress) to the approved HTTPS host and canonical repository path, for example `https://dev.azure.com/contoso/Finance/_git/Payments`. Reject redirects, alternate spellings, ambiguous encodings, unexpected ports, duplicate authorization headers and overlapping allow rules. Preserve independently approved inference routes.

| Request | What Git needs it for | Default policy |
| --- | --- | --- |
| `GET …/info/refs` | Discover references for a fetch or push. Git passes the requested service in the query. | Allow only for the active repository. Never rely on query matching to separate reads and writes. |
| `POST …/git-upload-pack` | Fetch Git data, including the network step of a pull. | Open for approved reads only. |
| `POST …/git-receive-pack` | Send commits and update remote references. | Closed unless the developer grants writes to this destination. |
| Other repositories, REST APIs, Git LFS, submodules and package feeds | Separate operations with different destinations or privileges. | No implicit Git grant. Evaluate separately. |

A read grant can expose other objects in that repository. A write grant can publish any update Azure Repos permits for that developer at that destination. In [Git over HTTP](https://git-scm.com/docs/gitprotocol-http), the [branch names, commit IDs and multiple reference updates](https://git-scm.com/docs/gitprotocol-pack) travel in the body. The ACA webhook sees only metadata. A short grant cannot enforce “only this commit” or “only this branch”.

### Pull as the developer

A [Git pull](https://git-scm.com/docs/git-pull) combines a fetch and a local update. Ask the provider for a read grant on the team repository (`upstream`), then run Git in the sandbox. Verify the canonical source independently of editable Git remote names.

```sh
# Inside the sandbox during the read grant
git fetch --no-tags upstream refs/heads/main
fetched=$(git rev-parse --verify 'FETCH_HEAD^{commit}')

# After the provider closes the grant and the fetched commit is verified
git merge --ff-only "$fetched"
```

Run the merge only on a clean `main` with the original branch, tip and expected fetched commit unchanged. For a feature branch, dirty files or divergent history, stop after fetch and preserve the work. The [current setup](../packages/aca-provisioning/assets/configure.sh) creates a local `main` even for a different source. Preserve branch and tracking information, require an explicit branch choice for tags and allow a bounded [deeper fetch](https://git-scm.com/docs/git-fetch) if shallow history prevents verification.

### Push as the developer

A [fork in Azure Repos](https://learn.microsoft.com/en-us/azure/devops/repos/git/forks?view=azure-devops) is another repository linked to the original. It has its own HTTPS path. The gateway can allow writes there while denying team-repository pushes.

```mermaid
flowchart TB
    Team["Team repository · Payments"] -->|"Read through ACA"| Work["Sandbox checkout"]
    Work -->|"Edit, test and commit B"| Local["Local branch · agents/invoice-123"]
    Local -->|"Push through ACA as the developer"| Fork["Private fork · Payments-agent"]
    Fork -->|"Developer opens a pull request"| Review["Team review and protected checks"]
    Review -->|"Approved merge in Azure Repos"| Main["Team repository · main"]
```

1. **Choose an approved fork.** Validate the private fork’s ID, upstream relationship, visibility and retention. Creating a fork makes another copy of company code. Inspect [pipeline triggers](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git?view=azure-devops), service connections and runner permissions. Avoid privileged automation on the fork.
2. **Review the work.** The agent can edit and commit `B` locally without Azure credentials. On reconnect, show the diff, expected destination tip, branch and CI implications. Ask the provider for a separate, short write grant for the verified fork (`origin`).
3. **Publish and verify.** Run `git push --no-follow-tags origin "$reviewed_commit:refs/heads/agents/invoice-123"` inside the sandbox. Supply the reviewed ID as the source. Never request a force push, deletion or mirror. Close access even on failure. Have the provider verify the remote tip and [push record](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pushes/get?view=azure-devops), including all updated refs and `pushedBy`. Reconcile a lost response before retrying.
4. **Review separately.** Start with a developer-created pull request. Require protected checks and [renewed review after changes](https://learn.microsoft.com/en-us/azure/devops/repos/git/branch-policies?view=azure-devops). Git author and committer fields are editable. A push under Alex’s identity establishes who authenticated it. It cannot prove that Alex personally reviewed the contents.

> Allow Git writes to your private Payments-agent fork as Alex? The intended destination is agents/invoice-123. While access is active, any process in this sandbox can use your Git write permissions on this fork. The team repository stays closed to pushes.

If forks are disabled, keep direct pushes off unless the platform explicitly accepts the developer’s effective rights on the team repository. Assess [branch permissions](https://learn.microsoft.com/en-us/azure/devops/repos/git/branch-permissions?view=azure-devops), inherited rights, branch creation, tags, force push and bypass rights. For an exact reviewed change, consider the constrained patch tool below.

### What can continue when VS Code closes?

| Developer choice | While VS Code is closed | Exposure |
| --- | --- | --- |
| **Checkout only** · default | Edit, test and commit locally. Request new access on return. | No continuing Azure Repos route. Unpublished work depends on the sandbox lifetime. |
| **Pull on demand** | A new pull waits for the developer. | Brief read access to the approved repository, including objects beyond the selected commit. |
| **Keep read access** · opt in | Fetch or pull until the grant expires or the provider denies access. | Any sandbox process can exercise that read access. |
| **Push on demand** · recommended for writes | Commit locally and wait for approval on reconnect. | Temporary write access to the approved repository. Prefer a dedicated fork. |
| **Unattended push to fork** · separate opt-in | Publish to the fork while authorized. The team still reviews the pull request. | Code can publish without individual review and trigger CI. Require explicit platform approval of this risk. |

Reconnecting to Agent Host uses the normal ACA ingress sign-in and saved host key. It never reopens a Git grant. A pull or push requires an active grant for the same developer. Any process in the sandbox can exercise an open grant, including project scripts.

The [current bridge](../packages/remote-ahp/src/registration.ts) requests `retention: 'contributingClient'` for the optional Foundry model. After the last contributor leaves, running turns can drain and the source is withdrawn from new work. For a dedicated sandbox, request `retention: 'host'` when registering the model, including on reconnect. The [AHP model source guide](https://microsoft.github.io/agent-host-protocol/draft/guide/model-sources.html) and [our pinned Agent Host implementation](https://github.com/microsoft/vscode/blob/b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97/src/vs/platform/agentHost/node/agentHostModelSourceRegistry.ts#L168-L225) support that lifetime. Keep the Foundry managed identity on the ACA egress route.

That setting keeps a model available to the running host. It does not schedule another turn, answer a tool approval, prevent suspension or restore state after restart. Verify disconnected work with a real model request after the client has left. Pause for decisions requiring the developer.

**There is a deadline.** The [current policy](../packages/aca-provisioning/src/policy.ts) deletes the sandbox one hour after creation. The [container](../packages/aca-provisioning/assets/setup.sh) also runs for one hour and [Agent Host](../packages/aca-provisioning/assets/start.sh) has an idle timeout. Align all three with the task and the group's idle policy. Until durable workspace storage or an explicit export exists, reconnect and publish before deletion. An unpushed commit disappears with the workspace.

## Could the agent use Azure DevOps remote MCP instead?

**For reading code and collaborating on a pull request, yes. For publishing an agent’s local commit, the documented tools leave a gap.** Consider the same invoice fix. Commit `A` already exists in Azure Repos. Commit `B` exists only in S42. Creating a branch pointing at `A` cannot transfer the files and Git objects that make up `B`.

| Goal | [Microsoft’s remote tool catalog](https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server?view=azure-devops#repos) | Consequence for the workspace |
| --- | --- | --- |
| Explore the repository | `repo_repository`, `repo_branch`, `repo_search_commits` and `search_code` | Find a repository, branch, commit or relevant code. |
| Fetch file contents | `repo_file` with `list_directory` and `get_content` | Read selected text files at one pinned revision. A client could assemble a snapshot. This gives no Git history or faithful checkout of binary files, modes, symlinks or LFS content. |
| Update a working tree | No documented Git clone, fetch, pull or merge tool | Use Git for a real checkout, incremental updates and local merges. |
| Publish edits | `repo_create_branch` creates a branch. No documented tool uploads new files, commits or packs. | Publish `B` separately before opening a pull request. |
| Review and collaborate | `repo_pull_request` can read changes. `repo_pull_request_write` can create a pull request and also update it or vote. | Allow creation only after verifying the remote source and target. Test cross-fork support separately. Keep approval and merge with the team. |

### Two ways to authenticate the agent

**Direct client.** The agent’s Model Context Protocol (MCP) client connects over Streamable HTTP to `https://mcp.dev.azure.com/{organization}`. The developer signs in through delegated Entra OAuth. Microsoft lists [VS Code and GitHub Copilot CLI](https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server?view=azure-devops#supported-environments) for Entra-backed Azure DevOps Services organizations. Our client would be Copilot CLI running under Agent Host inside the dev container. A desktop VS Code MCP entry does not establish that remote session. Prove browser callback handling, [headless sign-in](https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server-troubleshooting?view=azure-devops) and credential storage. Exclude this path if reusable user credentials would reach the guest.

**Preferred enterprise option.** Let the company [expose the remote MCP server through APIM](https://learn.microsoft.com/en-us/azure/api-management/expose-existing-mcp-server). The agent uses a fixed internal endpoint configured by the platform. The gateway verifies the sandbox, enforces the grant and supplies Alex’s separate MCP credential to Microsoft. Here APIM handles the actual MCP messages, unlike the metadata-only Git webhook.

```mermaid
flowchart TB
    Agent["Copilot CLI inside S42"] -->|"Request file at commit A"| Egress["ACA egress restricts the destination"]
    Egress -->|"Platform-authenticated sandbox context"| GW["Company MCP gateway"]
    GW --> Auth{"Grant permits this tool, action and repository?"}
    Auth -->|"No"| Stop["Reject without calling Microsoft"]
    Auth -->|"Yes"| Conn["Use Alex’s separate MCP connection"]
    Conn -->|"Delegated repos.read"| MCP["Azure DevOps remote MCP"]
    MCP -->|"Text for the requested file"| Reply["Gateway returns the result to S42"]
```

1. **Prove the caller again.** An ordinary proxy request to the MCP gateway does not automatically carry ACA’s webhook payload. Require a platform-authenticated per-sandbox identity or a provider-controlled mapping, for example a separate proxy-only credential bound to this sandbox and destination. Remove caller-supplied identity headers. Deny if only a shared group identity or a guest-provided sandbox ID is available.
2. **Authorize a different resource.** Use a separate per-user connection for the [Azure DevOps MCP enterprise application](https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server?view=azure-devops#oauth-scopes) (`2a72489c-aab2-4b65-b93a-a91edccf33b8`). Verify Alex independently and test consent, resource audience, delegated scopes and refresh with the chosen provider. For v2, request `offline_access` if renewal is needed. Never forward a Git, ingress or gateway token to MCP. Follow [MCP token handling guidance](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices).
3. **Begin read-only.** Grant `repos.read` and exclude the broad legacy `Ado.Mcp.Tools` permission. Have the gateway overwrite the client’s filtering headers with `X-MCP-Readonly: true` and an explicit `X-MCP-Tools` list. Do not combine the latter with `X-MCP-Toolsets`. Enforce the approved organization, project, repository and arguments independently. Block unscoped searches. Treat returned repository content as untrusted.
4. **Separate writes.** A later `repos.write` grant could allow `repo_pull_request_write` with only the `create` action. Tool-name filtering alone would also expose voting and updates. Require [gateway enforcement](https://learn.microsoft.com/en-us/azure/api-management/secure-mcp-servers) on each `tools/call`, including its action and arguments. Reject unrecognized shapes and batches. Bind sessions to the grant, preserve streaming and prevent direct connections around the gateway. ACA’s webhook cannot see JSON-RPC bodies.

### Recommended combination and an MCP-only alternative

**For a developer workspace**, fetch `A` with Git, edit and test in the sandbox, then push `B` to a verified private fork. Use Microsoft’s remote MCP server for context and review. Start with manual pull request creation. If validated, let MCP open a pull request after the provider verifies that `B` exists on the remote branch. Review-only tasks can use MCP without a checkout.

**For small, approved text edits**, an existing platform could [publish a constrained REST operation as an MCP tool](https://learn.microsoft.com/en-us/azure/api-management/export-rest-mcp-server). A trusted handler would store the proposed patch outside the guest, obtain approval of the exact content and bind it to a repository, permitted paths, target branch, expected old tip and expiry. It would call [Azure DevOps Pushes – Create](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pushes/create?view=azure-devops-rest-7.1) with the correct `oldObjectId` and Alex’s Git/REST connection. Reject stale tips, altered patches and duplicate submissions. Azure DevOps creates the commit, so its ID can differ from `B`. This requires a custom platform operation beyond Microsoft’s hosted MCP catalog. Never expose a general REST proxy to the agent.

## What the industry examples establish

| Product | Documented behavior | Lesson for Remote AHP |
| --- | --- | --- |
| [Anthropic-hosted Claude Code](https://code.claude.com/docs/en/cloud-environments#github-proxy) | A GitHub proxy exchanges a scoped session credential for the real credential outside the VM. It rejects branch deletion and tag pushes. GitHub rules govern which branches can change. | Keeping a credential outside the VM and restricting the destination branch are separate decisions. |
| [GitHub Copilot cloud agent](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations) | Write access is limited to a single branch. Human review governs merges and workflow execution requires approval by default. | Separate code generation, permission to publish and permission to run CI. |
| [GitHub Agentic Workflows](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/about-github-agentic-workflows) | Read-only access is the default. Declared, validated outputs handle writes. The [pull request workflow](https://github.github.com/gh-aw/reference/safe-outputs-pull-requests/) supports limits on patches and protected files. | Let an agent propose a change. A trusted component can decide where and how to apply it. |
| [OpenAI Codex Cloud](https://learn.chatgpt.com/docs/environments/cloud-environments) | A shared environment can require personal network secrets. Its HTTPS proxy substitutes values for approved destinations. Git access can be limited to selected repositories where available. | Share the environment definition. Bind personal access to the person running the task. |
| [Docker Sandboxes](https://docs.docker.com/sandboxes/credentials/injection/) | An external proxy matches a request to a configured credential and destination. | Keep provider-specific injection inside the sandbox adapter. |

These examples describe different products and controls. They do not establish Azure Repos support for the same guarantees. Microsoft's [Copilot app preview for Azure Repos](https://devblogs.microsoft.com/devops/azure-devops-integration-with-the-github-copilot-app-public-preview/) confirms the branch and pull request experience. Its announcement does not establish how an independent ACA sandbox could obtain equivalent rights.

## Implementation boundaries and validation

**Earlier proposal.** The following examples describe the original `SandboxAccessProvider` design. See [the four provider interfaces](architecture.md#sandbox-providers) for the current implementation. Both VS Code editions share the [editor-independent Azure library](../packages/aca-provisioning/README.md). The platform chooses the allowed deployment mode and denies downgrades if the required operator or gateway is unavailable. A repository can suggest a source. It cannot select an account, executable, provider endpoint, group policy or write grant.

| Proposed provider call | Required behavior |
| --- | --- |
| `preview` and `reserve` | Resolve the canonical repository, ref and commit before a sandbox exists. Return only the necessary untrusted project metadata. Reserve a short-lived registration for the authenticated user. |
| `confirm` | Verify the reservation against the exact returned ID and controls. Keep the platform’s creation record separate from the client’s cleanup checkpoint. |
| `authorize` | Obtain a decision for a specific repository, operation and deadline. Return an opaque grant ID, actual permissions, expiry and state. |
| `status` and `revoke` | Authenticate and authorize every call. Return pending, active, expired, denied or sign-in required. Make revocation idempotent. IDs alone convey no rights. |

- **Before creation**, the [extension](../extensions/vscode/src/sandboxes/aca.ts) currently requests Azure DevOps access for [project preview](../packages/aca-provisioning/src/git.ts). Delegate this read too. Keep the existing relay an explicit choice.
- **During creation**, the [provisioner](../packages/aca-provisioning/src/workspace.ts) replaces egress for setup and runtime and then calls `fetchAzureRepo`. Add a separate path for platform-managed policy and remote fetch. Preserve the [existing verifier](../packages/aca-provisioning/src/policy.ts), which rejects webhooks. Validate the exact trusted policy independently. In a shared group, run privileged bootstrap, recovery and deletion through the operator. Never give its credentials to the extension.
- **On reconnect**, reconcile grant state and uncertain writes. Audit the authenticated developer, actual creation evidence, group, sandbox generation, approval mode, operation, destinations, intended and observed commits and outcome. Exclude tokens, consent URLs, webhook responses and repository contents.

### Two-developer acceptance tests

Use an approved disposable environment with separate test users, a disposable repository and synthetic credentials until isolation passes. Run the checks outside the extension as well as through it. Test both directions between Alex and Bea.

| Test | Passing result |
| --- | --- |
| Alex reserves R9, then changes CLI tenant, account or subscription before confirmation | The client stops. A different identity cannot redeem, view or extend R9. |
| Bea copies R9 to S43, confirmations race or a response is lost | No grant from a label, a duplicate or an ambiguous result. At most one binding. An identical retry returns the original result. |
| Bea uses the portal, CLI or SDK to manage S42 directly | She cannot enumerate private details, exec, read or write files, change a port or egress, snapshot, restore, delete or use Alex’s secrets. Repeat with known IDs and direct API calls. A successful peer action blocks the shared deployment. |
| Bea requests a second sandbox with custom identity settings, another user’s storage or an unapproved policy | No alternate creation path can expose the proxy identity, reuse Alex’s data or bypass the approved template. Check inherited roles too. |
| Alex and Bea each create, reconnect and delete their own workspace through the platform | Both workflows succeed. The management audit identifies the platform caller and the requesting user separately. Deleting S42 leaves S43 working. |
| S43 requests Alex’s connection, S42’s grant or a different repository | The gateway denies every mismatch. Guests cannot impersonate the proxy or obtain the bearer. Valid requests from S42 and S43 use their respective test accounts. |
| A grant expires, is revoked, the policy changes or S42 is recreated | New requests are denied even with a valid OAuth token. Reconnect and restore never reactivate old grants. |
| Setup fails after reservation, creation or confirmation | Deny access, reconcile the exact resource and verify cleanup. Leave the other developer’s sandbox and grants intact. |

### Then validate the integrations

1. **Read and renewal.** With the workstation off, fetch across a token renewal. Check the actor, no Git pack on the workstation and no credentials in guest state or logs. Fail closed on timeout or an interactive sign-in challenge.
2. **Disconnected execution.** Close VS Code after handoff, observe a fresh inference request and reconnect before expiry without re-entering the host key. Confirm Git stays closed.
3. **MCP read-only.** Initialize the packaged client, follow every page of [`tools/list`](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) and read a pinned file. Deny other repositories, expired sessions, edits and widened filters. Repeat after renewal.
4. **Writes last.** Use an isolated fork without privileged CI. Verify the authenticated pusher, conflicting tips, multiple references and lost acknowledgements. Deny upstream pushes. Verify cross-fork pull request creation and denial of votes and auto-complete before enabling MCP writes.

**Evidence so far.** Separate DEV experiments tested ACA metadata, [APIM provisioning with two managed identities](../demos/apim-isolation/README.md#observed-results) and [one Azure CLI user with an actual Agent Host](../demos/apim-isolation/agent-host.md). The last experiment used a fixed secret reference and routed Git traffic through APIM. The proposed webhook approach would send only authorization metadata through APIM. The pinned SDK serialized a named webhook policy and `egressPolicyId` against a synthetic transport. Two interactive users, a private Azure Repos endpoint, Credential Manager renewal, OBO, disconnected inference and remote MCP still need live tests.
