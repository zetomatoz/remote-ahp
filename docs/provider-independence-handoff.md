# Remote AHP provider independence

**Handoff for the next engineering session · 26 December 2026**

The new version implements all four proposed TypeScript interfaces. **Keep them.** The shared library can run the same Git-based setup with different implementations. The remaining question is whether a platform with different policies can use Remote AHP without pretending to be Azure or requiring a Git account.

**Start with two small changes.** Give deletion its own time budget during rollback. Then prove that a second Managed provider can open an empty workspace in both VS Code editions with no Azure sign-in, Git consent or outbound grant. That exercise will expose the assumptions worth removing before investing in another cloud.

## Where this review starts

I reviewed the local working tree on `main` over `97301f0`. The extension manifest still said `0.11.1`. The new provider package, registry, Managed adapter and several tests were untracked at review time. Use this checkout or a later commit containing those files. The local tag `vscode-v0.11.1` predates the new package. Check `git status --short` and the files below before starting. Preserve concurrent changes.

The [local architecture guide](architecture.md#sandbox-providers) explains the terminology. The [Azure operations guide](enterprise.md#what-the-dev-test-covered) records earlier live evidence for 0.11.0. This refactor still needs its own end-to-end validation.

## What already works

**Mode answers who controls setup. Provider answers which implementation does it.** In Managed Mode a platform approves the plan and operates the sandbox. In Direct Mode the developer uses their own management permissions. Both current implementations create an Azure Container Apps (ACA) sandbox. Other platforms could support either mode.

| Proposed boundary | Implemented in the working tree | What remains |
| --- | --- | --- |
| `ProvisioningGateway` | Returns the approved profile and verifies saved requests against the trusted target. | Specify how another platform proves ownership and handles changes to an approved profile. |
| `SandboxProvider` | Creates, waits, checks out, starts Agent Host with a key verifier and reconciles deletion. | Allow a workspace that needs no checkout. |
| `CredentialProvider` | Checks connection status, obtains a login link and confirms consent. The interface exposes no Git token. | Let a provider omit consent or use an existing organizational connection without dummy login methods. |
| `EgressProvider` | Opens read or write access to one repository and closes access. | Express the actual grant and expiry when another backend needs different limits. |
| VS Code integration | Both editions use a trusted registry, lazy loading, a recovery journal and Secret Storage. | Make commands reflect provider capabilities and exercise another provider through packaged clients. |

The [shared lifecycle](../packages/sandboxes/src/index.ts) is editor-independent. The [Azure factory](../packages/aca-provisioning/src/managed.ts) binds the four implementations to one authenticated API Management (APIM) gateway. The [VS Code registry](../extensions/vscode/src/sandboxAdapters.ts) chooses which adapter to load. These are three useful boundaries to preserve.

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

### 1. Fix rollback after a slow revoke

**Reproduced locally.** In [`ManagedProvisioner.provision`](../packages/sandboxes/src/index.ts), the failure handler creates one 60-second signal for both closing Git and removing the sandbox. I simulated checkout failure and expired that signal during close. The subsequent removal stopped before `SandboxProvider.remove` ran. The journal survived, leaving cleanup to the developer or platform expiry.

Give revocation and deletion independent bounded deadlines. Preserve owner verification for both. When revocation is uncertain, still attempt verified deletion. Clear the journal only after confirmed absence. Retain an actionable recovery entry on a deletion timeout.

**Acceptance test** — extend [the lifecycle suite](../packages/sandboxes/test/lifecycle.test.ts) with a deterministic timeout during close. Assert that removal receives a fresh, live signal, runs exactly once and clears the journal only on success. Cover failed deletion too. Avoid a real minute-long wait.

### 2. Make checkout optional end to end

**Current constraint.** The provisioner always checks credentials, grants read, calls checkout and closes Git. The [editor adapter contract](../extensions/vscode/src/sandboxAdapters.ts) requires `link` and `access`. The [picker and saved workspace actions](../extensions/vscode/src/sandboxes.ts) offer Git for every Managed provider. The existing [second adapter test](../extensions/vscode/test/managed.test.cjs) supplies both methods and runs in the source suite with a synthetic WSS destination.

**Proposed direction.** Let the trusted adapter derive a discriminated setup plan from the verified profile. Keep native provider profiles. There is no need for a second universal infrastructure schema.

```ts
type CheckoutPlan<Target, Profile> =
  | { kind: 'none' }
  | {
      kind: 'git'
      credentials: CredentialProvider
      egress: EgressProvider<Target, Profile>
      checkout: (sandbox: Active<Target, Profile>, signal: AbortSignal) => Promise<void>
    }
```

This sketch groups the existing Git-dependent operations. Keep the current Azure factory compatible by mapping its existing profile to the Git variant. Only the platform can approve an empty plan. Missing consent, malformed configuration or an unavailable broker must never select it. For a Git plan, failure to close checkout access must still prevent startup.

Have the registration advertise supported actions for the initial picker. Use the verified plan to decide which actions a saved workspace supports. Keep revocation available for incomplete Git workspaces. Never let a local capability flag authorize a grant. The platform remains responsible for each decision.

**Acceptance test** — use a test-only second Managed adapter and a local AHP server. Run create → verify destination → save key → restart editor → reconnect → delete. Assert zero Git prompts, grants, Azure calls or repeated key prompts. Also verify that a cancelled Azure Git login still blocks creation. Test the packaged Marketplace and Insiders entry points without adding a test provider to public releases.

### 3. Separate provider selection from the connection method

**Observed limits.** The registry accepts multiple implementations, but `providerFor` returns the first ID or alias match. The [build](../extensions/vscode/build.cjs) explicitly lists two provider entry points. The [bridge destination types](../packages/remote-ahp/src/target.ts) support direct WebSocket addresses and ACA assignments. The [editor](../extensions/vscode/src/client.ts) acquires fresh ingress credentials specifically for ACA. A second provider can already return a supported WSS target. The generic library’s socket fixture alone does not establish editor connectivity.

- Reject duplicate IDs and aliases at registry construction. Reserve `managed`, legacy `enterprise` and `aca` for their existing records. Show a distinct provider label when more than one Managed adapter is available.
- Reopen and remove saved workspaces through their recorded provider and account. Test changed defaults, missing adapters and conflicting aliases. Keep recovery data when an adapter is missing.
- Use the existing WSS path for the first proof. Add a trusted connector for a different renewable ingress handshake only when a real backend requires it. Keep Git credentials, ingress identity and the Agent Host key separate.
- Keep the provider libraries and cloud SDKs out of the bridge, CLI and editor activation bundles. Verify lazy loading in both packaged editions.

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

**Checked in this review** — Node 24.24.0, 5/5 [shared lifecycle tests](../packages/sandboxes/test/lifecycle.test.ts) and 10/10 [Azure Managed adapter tests](../packages/aca-provisioning/test/managed.test.ts) passed. I checked the compiled dependencies against in-memory TypeScript output and ran a separate simulated revoke timeout. The Azure tests mock the gateway. I did not run the full build, packaged editor tests or live cloud validation.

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

> Read `docs/provider-independence-handoff.md` and inspect the current worktree, including untracked files. Keep the four existing contracts. First reproduce the shared rollback deadline issue in a deterministic regression test and fix it. Then add a trusted, test-only Managed provider with an empty workspace and prove create, reconnect and delete in both VS Code editions without Git or Azure. Keep Azure Git approval mandatory, preserve saved records and avoid changing the existing APIM deployment. Run the offline checks and report what remains unverified. Do not deploy or publish.
