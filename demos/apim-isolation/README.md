# APIM provisioning in a shared ACA sandbox group

These historical experiments led to [Managed Mode on Azure](../../docs/enterprise.md). Use the [platform setup](../../docs/enterprise.md#platform-setup) for a current deployment.

**Delegated inference.** The [two-developer Foundry lab](obo.md) uses a personal Credential Manager connection and an Entra on-behalf-of exchange. It checks user isolation, renewal, revocation and per-user token counts independently of Git.

**Git and token renewal.** The [Credential Manager lab](webhook.md) sends only ACA authorization callbacks to APIM. Git connects to an isolated server and leaves its repository data off the gateway and workstation.

**Follow-up with a real developer session.** The [Agent Host, VS Code and Git pilot](agent-host.md) used Azure CLI sign-in, the packaged extension and a disposable Entra-protected Git server. The steps below describe the earlier two-identity isolation test.

**DEV pilot, 24 December 2026.** Two independent Azure managed identities created workspaces from the same private .NET 10 disk in one East US 2 sandbox group. Each reached its own application. Both were denied access to the other workspace even with its exact ID and URL. Deleting the first workspace left the second serving its original response.

The gateway ran on Azure API Management (APIM) Consumption. It called Azure Container Apps (ACA) directly. There was no provisioning backend, job, queue, database or Remote AHP cloud service. This experiment used a fixed ASP.NET Core probe. The shipping extension, Agent Host, Copilot, Git delegation and interactive sign-in were outside the test.

## What ran where

```mermaid
flowchart TB
    A["Alpha · managed identity"] -->|"API token"| Gate
    B["Beta · managed identity"] -->|"API token"| Gate
    Gate["APIM validates issuer, audience, client ID, tenant and object ID"]
    Gate -->|"APIM system identity"| ACA["One disposable ACA sandbox group"]
    ACA --> Alpha["Alpha sandbox · .NET 10"]
    ACA --> Beta["Beta sandbox · .NET 10"]
    Alpha --> PA["Port 8080 · only Alpha"]
    Beta --> PB["Port 8080 · only Beta"]
```

1. A trusted operator used [image.mts](image.mts) to build and publish a small .NET 10 app offline in a clean `azure-dev` sandbox. The operator [committed the disk](https://sandboxes.azure.com/docs/sandboxes/disk-images) before starting the app and deleted the builder. Each new process generated its own random marker.
2. [gateway.mts](gateway.mts) deployed four operations. APIM [validated the Entra token](https://learn.microsoft.com/en-us/azure/api-management/validate-azure-ad-token-policy) and used [its system identity](https://learn.microsoft.com/en-us/azure/api-management/authentication-managed-identity-policy) for fixed ACA requests. The sandbox group had no attached workload identity.
3. [driver.mts](driver.mts) launched short-lived [Azure Container Instances](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-managed-identity) as **test clients only**. Each ran [client.mts](client.mts) with one identity and no group role. Separate tokens went to the company API, the ACA management API for denial tests and the ACA ingress.
4. Clients contacted their [Entra-protected endpoints](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth) directly. [audit.mts](audit.mts) independently verified the effective port policy, image, auto-delete, egress, storage and response from inside each sandbox using the trusted operator account.

| APIM operation | What the policy does |
| --- | --- |
| `POST /pilot/sandboxes` | Accepts an empty request. Creates a sandbox with a fixed private image, 2 vCPU, 4 GiB, no ports, deny-by-default egress and one-hour expiry. Writes the verified tenant, owner object ID and pilot ID as labels. |
| `GET /pilot/sandboxes/{id}` | Validates the ID and retrieves the sandbox from the fixed group. Checks owner, tenant and pilot before returning only its state. |
| `POST /pilot/sandboxes/{id}/activate` | Checks ownership, runs a fixed loopback readiness check, then opens HTTP port 8080 for the single authenticated principal. The client retries a readiness conflict. |
| `DELETE /pilot/sandboxes/{id}` | Rechecks ownership before deleting that ID. A missing or foreign ID returns the same empty 404. |

## Observed results

Both clients ran the same checks in opposite directions. A successful owner request served as the control for each denied peer request.

| Live check | Alpha | Beta |
| --- | --- | --- |
| Anonymous create | 401 | 401 |
| Supply owner in the body, header or query | 400 each | 400 each |
| Create and inspect own sandbox | 201, 200 | 201, 200 |
| Activate before and after application readiness | 409, 200 | 409, 200 |
| Read own endpoint again from a fresh client | 200, same marker | 200, same marker |
| Read peer endpoint with a valid ingress token | 403 | 403 |
| Anonymous ingress | 401 | 401 |
| Inspect, activate or delete peer through APIM | 404 each | 404 each |
| Call ACA management directly | 11 × 403 | 11 × 403 |
| Request peer endpoint from within the guest | 403 | 403 |
| Write different values to the same file path and read both back | Separate | Separate |
| Delete own sandbox and check again | 204, 404 | 204, 404 |

The 11 direct calls covered creation with copied labels, enumeration, reading self and peer, listing ports, listing files, adding a port, executing a harmless command, setting egress, snapshotting and deleting. Both clients knew both IDs. The direct peer ingress tests used valid bearer tokens. The in-guest requests used no bearer, so their 403 alone cannot establish which network component blocked them.

The operator verified two distinct local .NET markers against the external responses. Both ingress policies had exactly one tenant and one object ID with no email, suffix, anonymous or GitHub grants. Both VMs had enforced deny-by-default egress, no allow rules, no attached volumes and no connections. After Alpha's deletion the operator counted one VM and Beta's fresh client read its original marker. After Beta's deletion the inventory was empty.

**Cleanup verified.** The builder, private disk, two test sandboxes and disposable resource group were removed. No active pilot app registration or service principals remained. Azure retained a soft-deleted APIM record. The pre-existing DEV sandbox group was unchanged.

## What makes this safe enough to test

**Ownership depends on controlling every writer.** A label is caller-provided metadata. Here APIM constructs the entire create request and writes the owner from a validated token. Neither test identity can create directly, modify the labels, attach another identity or alter APIM. The lab administrator retained privileged access for image preparation, inspection and cleanup. A developer with equivalent permissions could bypass these controls. Review inherited roles, APIM policy editors, access to managed identities and alternate provisioning paths before using a shared group.

**This proves a narrow scenario.** Managed identities exercise application tokens. Repeat with two ordinary Entra users, delegated scopes, real group memberships and Conditional Access before enabling people. A human-facing policy must require delegated user tokens and bind the tenant-local user ID. The test client allowlist is specific to this lab. The experiment used public authenticated endpoints and a synthetic app. Repeat with private routing, Agent Host key verification, reconnect, hostile workspace code and the intended Git policies separately.

This prototype has no durable audit history, idempotent create or activation recovery, quotas or background reconciler. Each call must fit the [Consumption gateway request limit](https://learn.microsoft.com/en-us/azure/api-management/api-management-gateways-overview#gateway-runtime-limits). The client polls and explicitly activates once the app is ready. If the client disappears before activation, the sandbox expires with its port closed. Never blindly retry an uncertain create. Before production, handle lost responses and stale grants, restrict the gateway's data role, and reconcile state independently of the development machine.

See the [operator instructions](run.md) for a separate disposable run. The reported numbers are from the live pilot. The test harness subsequently gained stricter assertions for the measured status codes, marker continuity and returned port settings.
