# Remote AHP provider independence

> Historical design notes for 0.12.0. See [the current sandbox defaults](architecture.md#sandbox-providers) and [OpenShell on Azure](../infra/openshell/README.md) for new deployments.

**Working tree after 0.12.0** · The shared lifecycle now supports platform-approved empty workspaces. Azure remains the only production provider and still requires Git consent in Managed Mode. The second provider is a test fixture. It ships in neither VSIX.

**Infrastructure decision.** Keep the existing Bicep templates, APIM policies and deployment workflow. The provider work is independent of the deployment tool. Any future change requires separate evidence of parity for resource ownership, private networking, role scopes, secret handling, policy enforcement and cleanup.

## What already works

**Mode answers who controls setup. Provider answers which implementation does it.** In Managed Mode a platform approves the plan and operates the sandbox. In Direct Mode the developer uses their own management permissions. Both current implementations create an Azure Container Apps (ACA) sandbox. Other platforms could support either mode.

| Proposed boundary | Implemented in the working tree | What remains |
| --- | --- | --- |
| `ProvisioningGateway` | Returns the approved profile and verifies saved requests against the trusted target. | Specify how another platform proves ownership and handles changes to an approved profile. |
| `SandboxProvider` | Creates, waits, checks out, starts Agent Host with a key verifier and reconciles deletion. | Exercise a real second platform. Empty workspaces use the smaller `SandboxLifecycle` contract. |
| `CredentialProvider` | Checks connection status, obtains a login link and confirms consent. The interface exposes no Git token. | Empty workspaces omit this provider. Test any future organizational connection against its actual broker. |
| `EgressProvider` | Opens read or write access to one repository and closes access. | Express the actual grant and expiry when another backend needs different limits. |
| VS Code integration | Both editions use a trusted registry, lazy loading, a recovery journal and Secret Storage. | Validate a second production integration. The offline tests exercise both extracted clients. |

The [shared lifecycle](../packages/sandboxes/src/index.ts) is editor-independent. The [Azure factory](../packages/aca-provisioning/src/managed.ts) binds the four implementations to one authenticated API Management (APIM) gateway. The [VS Code registry](../extensions/vscode/src/registry.ts) chooses which adapter to load. These are three useful boundaries to preserve.

## What swapping Credential Manager actually requires

In the current Managed deployment, Git runs **inside the sandbox**. The ACA egress proxy asks the APIM webhook to authorize each eligible request. APIM checks the active grant and developer identity, obtains a delegated credential from Credential Manager and returns an injection decision to the proxy. The proxy sends the authorized Git request to Azure Repos. The workstation and APIM stay out of the Git payload path.

```mermaid
flowchart TB
    client["VS Code · review plan and grant access"] --> gateway["Platform gateway · APIM today"]
    gateway -->|"Create and set policy"| box["ACA sandbox · Git runs here"]
    box -->|"Git HTTPS"| proxy["ACA egress proxy"]
    proxy -->|"Request details"| hook["APIM webhook · check owner, repo, operation and expiry"]
    hook --> broker["Credential Manager · developer grant and renewal"]
    broker -->|"Delegated credential"| hook
    hook -->|"Allow with credential or deny"| proxy
    proxy -->|"Allowed Git traffic"| repo["Private Azure Repos repository"]
```

Replacing the TypeScript consent adapter changes the developer experience. **Replacing the credential backend also requires the platform to use it.** An organization could retain ACA and APIM and replace the consent flow plus the credential lookup in the [connection policy](../infra/enterprise/policies/connection.xml) and [Git identity checks](../infra/enterprise/policies/verify-git.xml). The [webhook](../infra/enterprise/policies/webhook.xml) must still verify the live sandbox, owner, repository, operation and deadline. A replacement must demonstrate renewal and revocation outside the guest. No Remote AHP cloud service is required.

The current [adapter substitution test](../packages/aca-provisioning/test/managed.test.ts) records grant calls in memory. It proves the TypeScript composition works. Only a test against a working enforcement point can establish that an alternate broker actually authorizes Git.

**A useful second proof** would keep the same sandbox provider and replace only the credential and egress implementations. Use a local test broker and a disposable Git HTTP fixture. Give Alice and Bob different synthetic identities. Verify that Alice’s sandbox can fetch as Alice, cannot use Bob’s connection and cannot push during a read grant. Rotate the fixture credential outside the guest and verify the next approved request still works. This tests the independence of the two adapters separately from changing the sandbox platform. It cannot prove OAuth renewal against Azure DevOps.

## Review findings and recommended sequence

### 1. Rollback after a slow revoke (fixed in 0.12.0)

**Before the fix.** In [`ManagedProvisioner.provision`](../packages/sandboxes/src/index.ts), the failure handler created one 60-second signal for both closing Git and removing the sandbox. I simulated checkout failure and expired that signal during close. The subsequent removal stopped before `SandboxProvider.remove` ran. The journal survived, leaving cleanup to the developer or platform expiry.

Revocation and deletion now have independent deadlines and retain owner verification. The [lifecycle tests](../packages/sandboxes/test/lifecycle.test.ts) simulate a timeout during revocation, check that removal runs once with a fresh signal and verify that an unconfirmed deletion preserves the recovery journal.

### 2. Optional checkout (implemented)

A trusted provider can supply `checkoutPlan(approved)` to [ManagedProvisioner](../packages/sandboxes/src/index.ts). The gateway verifies the profile before selection. Only an explicit `none` plan skips Git. A `git` plan provides consent, egress and checkout operations. Existing Azure compositions always use Git. A missing connection, malformed plan, cancellation or failed close stops setup. Both paths preserve the two recovery checkpoints and verified host key handoff.

The [Managed editor tests](../extensions/vscode/test/managed.test.cts) add a local provider through the Node test loader. Both editions create a workspace, use a verifier to authenticate a loopback WebSocket, exchange AHP initialize and ping messages, reload the extension, reconnect with the saved key, reject another owner and delete as the original owner. The tests also cancel Azure consent while the second provider is available. They use a simulated editor and a local server, so they establish neither remote TLS compatibility nor live cloud authorization.

### 3. Provider selection and reconnect (implemented)

The [registry](../extensions/vscode/src/registry.ts) indexes trusted IDs and aliases once and rejects collisions, including `managed`, `enterprise` and `aca`. The [registrations](../extensions/vscode/src/sandboxAdapters.ts) describe picker actions without loading management SDKs. A provider can omit Git entirely, offer access without interactive linking or filter saved workspaces by recovery data. The gateway verifies the profile again before a grant. Incomplete Git workspaces retain revocation.

Both VSIXs include the same small registry module. A missing provider keeps its journal and key but prevents selection for reconnect or deletion. Restoring it allows recovery even if creation defaults changed. Direct WebSocket connections use the existing bridge. Add a new ingress handshake only when a real backend needs one.

### 4. Define what an independent platform must guarantee

**Before a second production integration**, write a small conformance suite that a platform team can run against its own implementation. Use the current Azure adapter as the reference. Document an HTTP binding with OpenAPI if a second team wants a compatible gateway. Keep the TypeScript contracts usable with other transports.

| Case | Required evidence |
| --- | --- |
| Two developers share a platform | Each developer can manage their own workspace. Cross-owner lookup, recovery, connection, grants and deletion fail even with known IDs. |
| Lost create response | Recovery uses the original request ID without replaying creation. Unknown ownership preserves the journal. |
| Profile changes while a workspace exists | New grants fail on a mismatched profile. Document how the original owner or an operator can safely revoke and delete. The Azure adapter currently compares the whole live profile even during removal. |
| Credential renewal | Use an approved disposable repository. After the original delegated token expires, obtain a fresh grant, pull and push, and verify the server-recorded developer identity. |
| Enforcement | Deny unapproved destinations and operations. Read cannot push. After revocation or grant expiry, fresh requests fail. No developer Git credential is accessible to the guest. |

Keep **grant expiry** separate from **OAuth token expiry**. Today the [Azure UI](../extensions/vscode/src/sandboxes/managed.ts) offers 15 minutes of read or two minutes of read/write. Renewal of the developer credential must never reopen a closed grant. Any guest process can use an open window. Repository permissions and branch policies still apply.

When a second backend has different grant limits, have it report the effective operation, server deadline and a revocable grant ID. Add status or list operations if concurrent grants become necessary. Defer a general policy language for inference and package restore until a real use case needs it. The platform should keep control of destinations, identities, authorization headers and maximum lifetimes.

## Guardrails and validation

- Preserve Managed as the default. Offer a one-time Direct choice only with no configured mode or gateway and when Direct is allowed. A failed Managed operation must stop. Never switch accounts or backends on failure.
- Keep trusted provider code and gateway settings outside project files. Preserve `/enterprise`, `/enterprise-hooks`, existing record aliases, command compatibility and the [settings migration](../extensions/vscode/src/azureSandboxSettings.ts).
- Keep checkpoints before creation and after assignment. Save the host key only after destination verification. Keep credentials, consent codes and raw backend errors out of journals and logs. Preserve the distinct Marketplace and Insiders loopback registration paths.

**For the implementation session** — follow [the project instructions](../.agents/AGENTS.md). With Node 24 and dependencies installed, run the focused tests first.

```sh
npm --prefix packages/sandboxes test
npm --prefix packages/aca-provisioning test
npm --prefix extensions/vscode test
bash scripts/check.sh
bash scripts/coverage.sh
```

The [full check](../scripts/check.sh) includes provider packaging and tests for both VSIXs. Treat any live cloud deployment as a separate exercise.

## Starting prompt for a new chat

> Read `docs/provider-independence-handoff.md` and the current working tree. Extend the provider tests with reusable ownership, recovery and grant conformance checks. Preserve optional checkout, mandatory Azure Git approval, rollback deadlines and saved records. Keep Bicep and APIM unchanged. Run the offline checks and report what still needs live validation. Do not deploy or publish.
