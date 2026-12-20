# aca-tunnel

Use OpenSSH or VS Code Agents to work inside Azure Container Apps (ACA)
Sandboxes. The `aca-tunnel` ProxyCommand carries SSH through **wstunnel**
over Entra-authenticated HTTPS ingress and Azure Private Link. The sandbox
exposes no public SSH port. A failed private connection stops there.

[Architecture and trial results](docs/architecture.md) ·
[Configure SSH](#connect-the-host-alias-to-your-wrapper) ·
[Session map](docs/sessions.md) · [Network prerequisites](docs/roadmap.md) ·
[Local checks](#local-checks)

**One sandbox per Copilot session** is the default workflow. Give each
task its own SSH alias, checkout and host key. Two sandboxes can share
a private endpoint IP while using different ingress hostnames.

![Two Agents sessions on a privately routed workstation use separate aliases and named wstunnel routes to independent ACA sandboxes through one private endpoint.](docs/agent-session.svg)

## What we verified

Two VS Code Agents conversations on a Mac built the same .NET sample in
separate sandboxes. Each wrote its own file. The Mac used a temporary
public ACI management connection to reach a client inside the VNet.
[Private client checks](experiments/private-ingress/PAIR.md) also covered
concurrent builds, rejected credentials and isolation after reconnect.

In [Experiment D](experiments/private-ingress/TOOLBOX_USER.md), remote
Copilot called GPT-5 nano and Foundry Toolbox over a private endpoint.
Foundry attributed all 17 requests to one developer. The trial used
short-lived delegated tokens and one approved public Learn search.
See the [evidence by experiment](docs/architecture.md#validation-record)
for earlier managed identity runs, attribution gaps and remaining work.

## How Container Apps relates to AKS

Microsoft [described regular container apps as running on Azure Kubernetes
Service (AKS)](https://azure.microsoft.com/en-us/blog/innovate-with-cloudnative-apps-and-open-source-on-azure/).
For this project, we use the [ACA Sandbox API](https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview)
to manage isolated workspaces. We need no cluster access, and we make no
assumption about how Microsoft orchestrates sandbox microVMs.

```mermaid
flowchart LR
    session["VS Code Agents<br/>One conversation"] -->|Assigned to| sandbox["ACA Sandbox<br/>One isolated microVM"]
    sandbox -->|Runs| workspace[".NET developer container<br/>Agent Host and project files"]
```

Microsoft provides the ability to create, suspend, resume and delete a
sandbox. We choose the developer image, control access and assign each
conversation to its own sandbox. The two-session GUI trial used manual
assignments. The task launcher now creates the mapping from a task name.
The developer still selects the corresponding SSH alias in Agents.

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

## Local checks

```sh
uv run --no-project --with pytest python -m pytest -q
uv run --no-project --with ruff ruff check .
(cd experiments/private-ingress && uv run --no-project --with certifi --with websocket-client python -B -m unittest discover -q)
uv build
```

These checks need no Azure sign-in. The package tests exercise destination
validation, session selection, credentials and documentation. The experiment
suite includes a loopback test with real wstunnel processes when installed.
The [SSH guide](docs/transports.md) explains the handshake and Agent Host
channels. Live trials require separate Azure resources and permissions.
