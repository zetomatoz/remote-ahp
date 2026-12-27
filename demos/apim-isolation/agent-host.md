# Agent Host, VS Code reconnect and Git through APIM

**Follow-up.** The [direct Git experiment](webhook.md) moves authorization to a dynamic ACA egress webhook. The earlier setup documented here sends Git through APIM and relies on a fixed credential in the sandbox group's secret store.

**Live DEV experiment, 24 December 2026.** A developer signed in through Azure CLI provisioned a workspace through Azure API Management (APIM). VS Code connected twice to the same Agent Host. After both desktop processes exited, Git in that workspace cloned, pulled, committed and pushed to an isolated Git server using an Entra-protected endpoint. No Azure Repos organization or repository was accessed.

This operator-run prototype predates [Managed Mode](../../docs/enterprise.md). The VSIX tested here consumed a prepared assignment and supported only Direct Mode for creation. The [two-identity experiment](README.md) used managed identities. This follow-up used one real developer who also had lab administration rights. It does not certify isolation for two human developers.

## What we verified

| Check | Result |
| --- | --- |
| Image | Private ACA disk with VS Code Agent Host, .NET SDK, restored dependencies and the [sample](../dotnet/). The sample ran as `acadev` and printed `{"greeting":"Hello, world!"}`. |
| Creation | APIM Consumption checked the developer's Azure CLI token, tenant, object ID and delegated `Sandbox.Use` scope. Its system identity created the sandbox and controlled its port. |
| Startup | A missing verifier failed with 400. A valid verifier started the listener. Only after readiness did APIM open port 8080 for that user. A valid ingress token with a wrong host key received 403. |
| VS Code Stable 1.151.1, Marketplace VSIX 0.10.0 | First launch prompted once and saved once. After disconnect and a full restart, the second launch prompted zero times and saved zero times. Each launch recorded two Azure CLI token requests. |
| AHP on each launch | Agents established an upstream connection. A second connection through the same extension bridge completed AHP 1.2.0 initialization, ping and an exact read of `/workspace/Program.cs`. |
| Git with access closed | Remote reads failed with 403. |
| Git with read access | Clone succeeded, then a fast-forward pull matched a new server commit. A local commit succeeded. A push failed with 403. |
| Git with write access | The server accepted one new `ahp-pilot` branch. Its tip matched the local commit. The server's `main` remained unchanged. |
| Git after revocation | Remote reads and pushes failed with 403. The local commit remained available. |

The [desktop harness](editor.cjs) uses an isolated macOS profile, installs the unmodified VSIX and automates prompt choices. It uses real VS Code commands, Azure CLI, Secret Storage and the Agents window. A one-use local socket supplies the key on first prompt only. The second process has no handoff available. The harness forgets the key and removes its test profiles. The Marketplace edition still uses its normal temporary **loopback** credential file.

**Evidence and cleanup.** In the delegated run, the client cloned `088658b`, pulled `34cf427` and pushed `195b9de`. Independent inspection confirmed the scratch branch at `195b9de` and main at `34cf427`. The server counted four ref advertisements, four upload-pack requests and one receive-pack request. The pilot finished with zero group secrets and zero sandboxes. The disk, both API registrations, both service principals and the disposable resource group were removed. APIM retained a soft-deleted record.

## How the credentials travel

```mermaid
flowchart TB
    User["Developer · Azure CLI"] -->|"Sandbox.Use"| APIM["APIM provisioning API"]
    APIM -->|"System identity"| VM["ACA sandbox · prebuilt .NET disk"]
    Desktop["VS Code + Remote AHP"] -->|"Entra ingress token and host key"| Gate["ACA port 8080 and key verifier"]
    Gate --> Host["Agent Host · acadev · /workspace"]
    VM --> Host
    VM --> Git["Git CLI · acadev"]
    Git -->|"HTTPS · no user credential in Git"| Egress["ACA egress proxy"]
    Secrets["Group secrets · user token and synthetic proof"] --> Egress
    Egress -->|"Exact Git requests only"| GitAPI["APIM fixture API validates Fixture.Git"]
    GitAPI -->|"Strip bearer · forward synthetic proof"| Repo["Disposable Git HTTP server"]
```

**Agent Host.** The [client](connect.mts) generates a 256-bit key and sends APIM only its SHA-256 verifier. A [fixed startup command](host-start.sh) generates a different internal key on each new workspace and supplies it to Agent Host through stdin. The listener runs as `nobody` and the host runs as `acadev` directly in the sandbox. This test used the sample project without the nested dev container. The prepared disk contains no user credential. APIM handles provisioning only on this path. VS Code reaches the ACA endpoint directly.

**Git.** We ran two independent fixtures. In the first, the egress proxy supplied a synthetic Git credential directly to the fixture. In the second, Azure CLI obtained a short-lived user token for a dedicated Git test API. Its only delegated scope was `Fixture.Git`. This was a separate audience from the provisioning API. The operator stored the token in the disposable sandbox group's secret store. The [egress rule](git-policy.mts) held a reference to that secret. [ACA inserted the header outside the guest](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress). The [Git API](git-entra.mts) checked the audience, tenant, user, Azure CLI client and delegated scope on every request and removed the bearer before forwarding. A second synthetic header protected the fixture backend. The unauthenticated gateway request returned 401. A valid user token without the synthetic proof reached the backend and was refused with 403.

Git pack data stayed in Azure. In the delegated run it passed through APIM. The operator started fixed Git commands in the sandbox via ACA management and checked the resulting refs independently. No Git data relay ran on the developer's computer. The test used a synthetic commit author. Commit authorship and authorization to push are separate.

| Egress setting | Allowed requests to the one approved HTTPS repository |
| --- | --- |
| Closed | None |
| Read | `GET /info/refs` and `POST /git-upload-pack` |
| Write | Read rules plus `POST /git-receive-pack` |

Local edits, builds and commits need no network grant. The HTTP policy cannot enforce branch rules inside Git payloads. The fixture's receive hook allowed creation of one scratch branch only. A production deployment must enforce branch permissions at the Git provider.

## Boundaries and next test

The new APIM operations apply to the exact workspace, developer and test destination selected by the platform. They accept no caller-provided shell command, remote URL or egress document. The prototype has no credential renewal. Any process in the workspace can exercise an open Git grant. Privileged administrators can reveal group secrets or change policy. Close egress, verify the effective policy, remove the secret and check denial. Secret deletion by itself does not invalidate an already issued Entra token.

The experiment used public TLS endpoints in a disposable group. It did not test Azure DevOps repository permissions, private networking, unattended renewal, a Copilot prompt, or a deployment in which the developer has no administrative rights. An Azure DevOps token has a different audience. Do not substitute one into this lab. The [later Azure Repos test](../../docs/enterprise.md#what-the-dev-test-covered) used two developers and personal Credential Manager connections. See the [Git access design](../../docs/git-access-design.md).

[Reproduce the experiment](host-run.md)
