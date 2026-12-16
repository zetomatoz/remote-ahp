# aca-tunnel

Connect OpenSSH to Azure Container Apps (ACA) Sandboxes. The default
`aca-tunnel` **ProxyCommand** uses wstunnel over Entra-authenticated HTTPS
ingress through Azure Private Link. Choose ACA Exec explicitly for a
sandbox without ingress. Neither path exposes a public SSH port.

**One sandbox per Copilot session** is the default workflow. Give each
task its own SSH alias, checkout and host key. Two sandboxes can share
a private endpoint IP while using different ingress hostnames.

![Two Agents sessions on a privately routed workstation use separate aliases and named wstunnel routes to independent ACA sandboxes through one private endpoint.](docs/agent-session.svg)

**Verified in Azure** — a [temporary client inside the VNet](experiments/private-ingress/PAIR.md)
used two named SSH aliases to build the .NET sample concurrently in separate
developer containers. Both rejected missing and invalid tokens and the other
sandbox's SSH key. Files and processes remained separate after reconnecting.
The [original restricted probe](experiments/private-ingress/SSH.md#results)
is a separate single-sandbox test.

**Verified from a Mac** — two VS Code Agents conversations completed on
separate ACA Sandboxes. Each Copilot session ran the .NET checks and wrote
its own file. Fresh SSH connections confirmed the separation. The test used
the temporary public first hop below. See the [observations and reproduction
steps](experiments/private-ingress/MAC.md) and the [network options and
roadmap](docs/roadmap.md).

## How Container Apps relates to AKS

**Why start at the sandbox layer?** A developer needs an isolated workspace
for a task, a way to return to it and a way to release it. An internal
platform team can build that experience on Azure Kubernetes Service (AKS).
Azure Container Apps (ACA) already exposes much of the lifecycle through
its sandbox API.

```mermaid
flowchart TB
    need["One isolated workspace per agent task"]
    need --> internal["Internal team manages an AKS platform<br/>No workspace sandbox service today"]
    need --> managed["Microsoft manages Container Apps<br/>Sandbox API available"]
    internal -. proposal only .-> kata["Kata Containers<br/>Hardware isolation for a pod"]
    kata -. still needed .-> build["Platform team would supply<br/>workspace creation, state and cleanup"]
    managed --> sandbox["Isolated microVM per sandbox<br/>Create, suspend, resume and delete"]
    sandbox --> trial["Tested with two workspaces<br/>One sandbox per Copilot session"]
    classDef proposed fill:#fff2dc,stroke:#ab6624,color:#653508,stroke-dasharray: 5 4
    classDef azure fill:#def3ed,stroke:#207969,color:#10493e
    class kata,build proposed
    class managed,sandbox,trial azure
```

The proposal to use [Kata Containers](https://learn.microsoft.com/en-us/azure/architecture/guide/multitenant/service/aks)
would give each pod a lightweight VM with its own kernel. The proposal
stopped before a proof of concept, so we have no evidence that Kata failed
technically. Pod isolation alone leaves the developer workspace lifecycle
to the platform team.

[ACA Sandboxes](https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview)
let us start with that lifecycle already available. We still own the
developer image, access policy and mapping from a conversation to its
sandbox. In the trial we assigned the two conversations manually.

Microsoft describes [ACA as Kubernetes-powered](https://learn.microsoft.com/en-us/azure/container-apps/compare-options)
and [AKS as managed Kubernetes](https://learn.microsoft.com/en-us/azure/aks/compare-container-options-with-aks).
The analogy to an internal platform is useful for understanding who operates
what. These sources do not establish that the sandbox service runs on an AKS
cluster. The experiment requires no customer-managed cluster.

## Where the .NET workspace runs

[Sandboxes](https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview)
are a compute option alongside regular container apps and jobs. A sandbox
group organizes the instances. Each sandbox is a small isolated virtual
machine (microVM) with its own CPU, memory, disk and network boundary.
In our trial, Docker inside each microVM started a separate developer container.

```mermaid
flowchart TB
    subgraph aca["Azure Container Apps"]
        direction TB
        group["Sandbox group<br/>Operator assigns one sandbox per task"]
        subgraph a["Sandbox A · isolated microVM"]
            engineA["Docker engine"]
            subgraph devA[".NET developer container"]
                codeA["VS Code Agent Host + .NET SDK<br/>Workspace on the fix branch"]
            end
            engineA -->|starts| codeA
        end
        subgraph b["Sandbox B · isolated microVM"]
            engineB["Docker engine"]
            subgraph devB[".NET developer container"]
                codeB["VS Code Agent Host + .NET SDK<br/>Workspace on the tests branch"]
            end
            engineB -->|starts| codeB
        end
        group --> engineA
        group --> engineB
    end
    style a fill:#e5efff,stroke:#4778b5,color:#103565
    style b fill:#def3ed,stroke:#207969,color:#10493e
    style devA fill:#fff,stroke:#4778b5,color:#103565
    style devB fill:#fff,stroke:#207969,color:#10493e
```

The boxes show where code runs. VS Code Agents on the Mac attached over SSH
to each **already running** developer container. Our launcher started those
containers from a .NET Dev Containers image. Having VS Code create or rebuild
them from `devcontainer.json` remains a [separate milestone](docs/roadmap.md).

For [private ingress](https://sandboxes.azure.com/docs/sandboxes/private-endpoints)
we linked the group to an ACA Express environment with a private endpoint.
That environment supplied networking for the trial. [Sandbox groups can
also exist independently](https://learn.microsoft.com/en-us/azure/reliability/reliability-container-apps-sandboxes).
The next drawing shows how the Mac reached them.

## From a Mac outside the private network

![A Mac uses an encrypted public Azure management connection to a temporary client. The client reaches two authenticated sandboxes privately.](docs/mac-to-aca.svg)

The **orange** line is an optional, temporary [Mac trial](experiments/private-ingress/MAC.md)
through Azure Container Instances (ACI) exec. That part crosses the public
internet. The **green** line runs from the ACI client over Private Link into
ACA. Only use the orange route where the public management hop is allowed.
A workstation with its own private route and DNS can use the default adapter
directly. The Mac trial never runs automatically.

## Choose a transport

![The default wstunnel route uses Private Link and Entra. Explicit ACA Exec uses the regional management API and a Python bridge.](docs/providers.svg)

There is **no automatic fallback**. Private connection failures never
select ACA Exec. The existing `run_exec`, `run_command` and `aca_exec`
interfaces retain their original command-stream behavior.

## Connect the host alias to your wrapper

Use Python 3.10+ on macOS or Linux. Install [wstunnel 11.1.0](https://github.com/erebe/wstunnel/releases/tag/v11.1.0)
from a verified release on each end. The private client needs an existing
Azure CLI sign-in, a trusted executable search path and a private route
with DNS for the approved endpoint. The CLI never provisions resources.

```sh
python3 -m pip install .
aca-tunnel --help
python3 -m aca_tunnel --help
```

Prepare a [private session map](docs/sessions.md) with
the verified sandbox IDs, private port hostnames and endpoint IPs.
Pin each SSH host key under a distinct alias through a trusted channel
before connecting. Use absolute paths for the client and map.

```sshconfig
Host aca-fix
    User vscode
    IdentityFile ~/.ssh/aca-fix
    IdentitiesOnly yes
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/aca-tunnel --session fix --sessions-file /absolute/path/to/sessions.json

Host aca-tests
    User vscode
    IdentityFile ~/.ssh/aca-tests
    IdentitiesOnly yes
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/aca-tunnel --session tests --sessions-file /absolute/path/to/sessions.json
```

### Follow a private connection

![The client uses WSS on 443. Entra protects 8080 ingress. The server reaches only SSH on loopback 2222 inside the nested .NET test container.](docs/ssh-path.svg)

The [private adapter](aca_tunnel/providers/wstunnel.py) checks that DNS
returns only the supplied private IPv4 address before acquiring a token.
It verifies the TLS hostname and sends the bearer via a protected file
descriptor. Standard input and output carry SSH bytes. For a managed
identity on an Azure client use `--identity <client-UUID>`.
The Azure identity authorizes ingress. SSH separately verifies the host
and user keys. Verify the alias with `ssh -G aca-fix` before trying
`ssh aca-fix pwd` against a developer account.

See the [private deployment and validation guide](experiments/private-ingress/SSH.md)
for Bicep, costs, test setup and teardown. A private Azure client reached
a manually started nested .NET container and built the sample. The test
account accepts fixed checks only. It cannot run `pwd` or start an editor.

## What about the Agents window?

Choose a different named SSH alias for each new conversation. Use the same
alias when reconnecting to that conversation. [Named sessions](docs/sessions.md)
reject duplicate primary sandbox IDs or hostnames. To [opt in to sharing](docs/sessions.md#opt-in-to-sharing),
the owner sets `allow_sharing` and the second entry uses `share_with`.
Worktrees separate edits within that shared sandbox.

OpenSSH does not supply a Copilot conversation ID. The operator or launcher
must assign the right alias. The CLI does not create or stop sandboxes.
See [how the Agent Host connects](docs/transports.md#the-vs-code-agents-window).
The low-level `--host <verified-FQDN> --ip <private-IP>` form still works
for direct connections outside the session map. See the [Mac validation
notes](experiments/private-ingress/MAC.md) for the workstation path and limits.

## Choose ACA Exec explicitly

Install `python3 -m pip install '.[aca]'` and use a separate alias with
its own verified host key. Use a signed-in Azure CLI user authorized for
the selected subscription. This command starts `/usr/sbin/sshd -i -e`
in the sandbox through the existing streaming exec provider.

```sshconfig
Host aca-exec
    User vscode
    IdentityFile ~/.ssh/aca-exec
    IdentitiesOnly yes
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/aca-tunnel --transport aca-exec --subscription <UUID> --resource-group <RG> --sandbox-group <group> --region <region> --sandbox-id <UUID>
```

Use `aca-tunnel --transport aca-exec --help` for details. If your deployment
requires a custom command or a container selector, keep using your Python
wrapper. See [ACA Exec and the Python command API](docs/exec.md) for the
bridge, protocol diagrams, compatibility imports and examples.

## Local checks

```sh
uv run --extra aca python -m pytest -q
uv run ruff check .
(cd experiments/private-ingress && uv run --no-project --with certifi --with websocket-client python -B -m unittest discover -q)
uv build
```

The suite uses fake ACA messages, real child processes and a loopback
WebSocket with a raw PTY. The [SSH integration](tests/test_transport_integration.py)
uses temporary keys and `sshd -i`. Some checks skip if loopback, OpenSSH
or login PTYs are unavailable.
These tests need no Azure sign-in. The original restricted trial predates the
packaged CLI. The later pair and Mac trials ran the named CLI from source on ACI. See [source recovery and validation limits](docs/provenance.md).

Read the [transport comparison](docs/transports.md) for authentication, network requirements and evidence.
