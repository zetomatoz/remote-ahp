# Workspace architecture and trial results

A developer chooses a named workspace for each task. The default
[SSH-free path](ahp.md) connects the VS Code Agents window to an existing
Agent Host through private ACA ingress. The explicit SSH fallback uses
wstunnel and an OpenSSH alias. The Agent Host, Copilot,
.NET build and checkout run inside a developer container in Azure.
Copilot opens separate outbound HTTPS connections for inference and tools.

[Platform setup](platform.md) · [Connect a workstation](connect.md) · [Validation record](#validation-record)

## Choose a transport

| Client | Sandbox listener behind Entra | Credentials after ingress |
| --- | --- | --- |
| Default AHP | Standalone VS Code Agent Host on port 8080 | Host connection token for this sandbox |
| Explicit `--transport wstunnel` | Restricted wstunnel server on port 8080 forwarding to loopback SSH | Pinned SSH host key and authorized user key |

[Follow one AHP turn](ahp.md) or [run the Azure test](../experiments/private-ingress/AHP.md).
The SSH experiments below use a different service on the port. Neither
path sends session traffic through the ACA management exec API.

## Where the code lives

For SSH, [task setup](../experiments/private-ingress/task.py) assigns a sandbox,
ingress hostname, SSH keys and branch to a task. The [session map](sessions.md)
selects that destination on reconnect. Two sandboxes can share a private
endpoint IP. Each gets its own hostname and pinned SSH host key.

The [bootstrap script](../experiments/private-ingress/dev-child.sh) creates
`/workspace` inside the running Docker container `acawss-dotnet`, copies
the sample and initializes Git as `acadev`. The portal shows the outer
sandbox filesystem. Its `/workspace` can be empty while the agent edits
files inside Docker. Export commits and uncommitted changes before deleting
the child or sandbox. Launching the child from VS Code remains untested.

## Who authenticates each connection?

For AHP see the [identity table](ahp.md#identity-boundaries). The following table covers the earlier SSH trials.

The [Mac trial](contributing.md#mac-trial-outside-the-private-network)
used a temporary client in Azure. Experiment D added delegated access to
the model and Toolbox. The drawing shows both public segments.

![Experiment D from the Mac through ACI to ACA and private Foundry, with the public Learn dependency](foundry-overview.svg)

| Connection | Principal and check | Boundary |
| --- | --- | --- |
| Mac to temporary ACI client | Developer authorized by Azure management | Public ACI exec WebSocket used in the Mac trial. Omit this client when private DNS and routing are available. |
| Private client to ACA ingress | ACI managed identity in the trial, Azure CLI sign-in for the direct client | wstunnel pins the private IP on TCP 443, verifies TLS for the sandbox hostname and supplies the Entra token. |
| SSH to the developer container | SSH client key and pinned host key | The [server allowlist](../experiments/private-ingress/restrictions.yaml) permits only TCP to 127.0.0.1 on port 2222. |
| Copilot to Foundry | Managed identity in the first trial, delegated Entra user in C and D | ACA egress selects a credential by exact host, method and path. Foundry checks the caller's role. |
| Toolbox to Learn | Public read-only search | The user attribution evidence ends at Toolbox. Only send public queries. |

The [SSH guide](transports.md) describes the Agent Host channels. Sandbox
management commands prepare and inspect the hosts separately. SSH into ACA
always uses wstunnel. There is no route through a public sandbox listener.

## Foundry configuration

The [Bicep template](../experiments/private-ingress/foundry.bicep) provisions
an AI Services account in East US 2 by default, project `agent-test` and
`gpt-5-nano` (2025-08-07, GlobalStandard, capacity 60). Public network
access and local key authentication are disabled. The private endpoint
and linked DNS zones serve the sandbox's outbound network. This endpoint
is separate from the one used for SSH ingress.

![Three model requests and one approved Learn search through Toolbox](foundry-pipelines.svg)

In [Experiment D](../experiments/private-ingress/TOOLBOX_USER.md), Azure CLI
on the Mac supplied two short-lived tokens for the same user. The controller
placed them in a temporary group secret. The egress rules removed API key
headers and replaced Authorization on matching POST requests.

| Private POST path | Entra audience | Role and scope |
| --- | --- | --- |
| `/openai/v1/responses` | `https://cognitiveservices.azure.com` | Cognitive Services OpenAI User on the account |
| `/api/projects/agent-test/toolboxes/aca-check/versions/1/mcp` | `https://ai.azure.com` | Foundry User on the project |

![Temporary delegated credentials selected by the ACA egress proxy](foundry-keyless.svg)

Any process in the trusted sandbox can use a matching route during the
grant. The proxy cannot filter JSON-RPC methods. The pinned Toolbox exposed
one read-only search. Removing the grant stops injection but issued tokens
remain valid until expiry. The controller provides no automatic renewal.
Use the [recovery procedure](../experiments/private-ingress/TOOLBOX_USER.md#scope-and-end-state)
if interrupted. The trial retained logging, resources and a project role.
Review those separately from removing credentials.

## Validation record

The [AHP runbook](../experiments/private-ingress/AHP.md) covers private
ingress, a real Foundry turn, and an optional desktop relay. The earlier
SSH and delegated identity observations below are from December 15–16, 2026. Each link includes
the scope of the trial and reproduction instructions.

| Trial | Observed result |
| --- | --- |
| [WebSocket](../experiments/private-ingress/README.md) and [SSH](../experiments/private-ingress/SSH.md) | Private upgrade and binary echo in West US 2, then a restricted SSH build in East US 2. |
| [Pair](../experiments/private-ingress/PAIR.md) and [Mac](../experiments/private-ingress/MAC.md) | Concurrent builds, wrong-key rejection, separate files and processes after reconnect. Two desktop conversations completed using the temporary client. |
| [Managed identity](../experiments/private-ingress/KEYLESS.md) | Four model requests from the sandbox during the hostname and build trial. A separate desktop session searched Learn via Toolbox. |
| [A · Mac](../experiments/private-ingress/ATTRIBUTION.md) | Four matched calls and 177 tokens. Four earlier calls were absent from the new diagnostics. |
| [B · Sandbox](../experiments/private-ingress/SANDBOX_USER.md) | Usage matched all 142 tokens. Caller identity matched two of three calls at last check. |
| [C · Agents](../experiments/private-ingress/AGENTS_USER.md) | Two model requests and 54,066 tokens attributed to the user. The hostname tool ran locally in the container. |
| [D · Agents and Toolbox](../experiments/private-ingress/TOOLBOX_USER.md) | Three model calls, 86,206 tokens and 14 MCP POSTs attributed to the same user. One search was approved and executed. Both routes returned 401 after cleanup. |

For D, compare [model logs](../experiments/private-ingress/attribution.kql)
using `callerObjectId` with [Toolbox logs](../experiments/private-ingress/toolbox_user.kql)
using `objectId` in the parsed properties. MCP initialization and discovery
contribute to HTTP counts. Use agent events to count actual searches.

See the [roadmap](roadmap.md) for private workstation access, concurrent
delegation, renewal and recovery tests.

## Presentation images

Download the PNG exports for [workspaces](Experiment-D-diagrams/00-remote-workspaces.png),
[network topology](Experiment-D-diagrams/01-foundry-overview.png),
[request sequence](Experiment-D-diagrams/02-foundry-pipelines.png) and
[credential injection](Experiment-D-diagrams/03-foundry-keyless.png).
