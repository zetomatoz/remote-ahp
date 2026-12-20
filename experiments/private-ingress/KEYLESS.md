# One keyless Copilot task in a private ACA sandbox

The launcher assigns one named task to a single disposable sandbox. The
remote VS Code Agent Host runs inside the .NET developer container and calls
GPT-5 nano on a private Foundry account. Azure Container Apps (ACA) supplies
the identity at its egress proxy. There is no Foundry key in the workspace,
in VS Code or on the Mac.

```mermaid
flowchart LR
    mac["Mac · VS Code Agents<br/>Select ACA private nano"] -->|"Public Azure management hop<br/>Encrypted SSH"| client["Temporary Azure client"]
    client -->|"Private Link · Entra<br/>wstunnel"| child
    subgraph sandbox["One ACA sandbox for this conversation"]
        child[".NET container<br/>VS Code Agent Host and Copilot"] -->|"Local tools"| tools["Read hostname via MCP<br/>Build and test .NET"]
        child -->|"POST Responses"| proxy["ACA egress proxy<br/>Inject managed identity"]
    end
    proxy -->|"Private endpoint"| model["Foundry · GPT-5 nano"]
```

## Mac Agents to Foundry Toolbox

```mermaid
flowchart LR
    desk["Mac Agents window"] -->|"Public Azure management hop<br/>Encrypted SSH"| aci["Temporary Azure client"]
    aci -->|"Private Link + Entra"| host
    subgraph dev["ACA sandbox · .NET developer container"]
        host["Copilot in the remote Agent Host"] -->|"Model request"| proxy["ACA egress proxy<br/>Managed identity"]
        host -->|"MCP over HTTP"| proxy
    end
    proxy -->|"Private endpoint"| llm["Foundry GPT-5 nano"]
    proxy -->|"Private endpoint"| tb["Foundry Toolbox<br/>Pinned version"]
    tb -->|"Public HTTPS"| docs["Microsoft Learn search"]
```

The desktop controls the session. Copilot in the sandbox makes two separate
kinds of requests. The [egress rules](desktop_toolbox.py) supply an Entra
token for `https://ai.azure.com` on the versioned MCP endpoint, and a token
for `https://cognitiveservices.azure.com` on the Responses endpoint. The
client supplies no key or token. Direct access from the sandbox to Learn is
blocked. Foundry calls the **public** Learn service. Use a public query only.

### Evidence from December 16, 2026

**Pass on VS Code 1.151.0.** In a separate signed-out profile, we selected
the remote SSH environment, `/workspace`, branch `mcp`, manual permissions
and **ACA private nano**. We asked for a single documentation search for
“Azure Container Apps sandbox ingress exposed ports private endpoints”.
We approved the exact public query once. The Agents window returned
[Private endpoints and DNS for virtual networks in Azure Container Apps environments](https://learn.microsoft.com/azure/container-apps/private-endpoints-with-dns).
That article covers the environment. Its content alone does not establish
sandbox-specific behavior.

| Check | Observation on the Azure service clock (UTC) |
| --- | --- |
| Authority | The restored Foundry account had public access and API key authentication disabled. We used a test identity with Cognitive Services OpenAI User on the account and Foundry User on the project. No provider credential was configured in either the Mac profile or the Copilot MCP registration. |
| Negative test | At 14:41:24 a direct MCP initialization from the sandbox received 401 without the identity transform. With the transform enabled, initialization and discovery at 14:41:32–33 exposed only the approved Learn search. The Python preflight did no search. The separate sandbox ingress tests rejected missing and invalid bearer tokens. |
| Origin | A temporary observer inside the developer container matched the developer's TCP sockets to the approved Foundry IP on port 443. It saw the Python preflight first, then the Copilot child of Agent Host at 14:43:40, 14:43:59, 14:44:22 and 14:44:24. It recorded timestamps and process metadata without recording credentials or message bodies. |
| Invocation | The remote Agent Host connected to `foundry`. The remote session log showed two connection steps and one `foundry-learn___microsoft_docs_search` execution, started 14:44:07 and completed successfully at 14:44:24. Copilot also read the saved tool output at 14:44:26. The sandbox file name matched the UI and its contents included the returned title and URL. |
| Network | After 14:42:00, ACA logged 18 POSTs to `/api/projects/agent-test/toolboxes/aca-check/versions/1/mcp` and five to `/openai/v1/responses` during the desktop test. Only the private Foundry host was allowed. The MCP count includes protocol traffic. The tool event count establishes one search. There were no direct sandbox requests to Learn. |
| Usage | For the desktop interval, Azure Monitor agreed with the UI on 137,502 processed prompt tokens and 2,373 generated tokens. The counts include tool context. The earlier preflight is excluded. |

The first network check selected the first address on a three-address
private endpoint. It stopped before registration and reverted to model-only
egress. The corrected check finds the unique NIC address associated with
the full `services.ai.azure.com` hostname and verifies the container's DNS
answer against it. Offline tests cover missing and ambiguous matches.

### Reproduce this search

1. On a fresh foundation follow the [setup below](#reproduce-on-the-dedicated-test-foundation).
   Use `foundry_trial.py up --tools` for the additional Foundry User role on
   the test project. Create one task and connect it before opening VS Code.
   In this example `mcp` is the task name. Use the same `--state-dir` throughout.
2. Create the [read-only Toolbox](toolbox.py) once. Use the numeric version
   it returns. The optional standalone `toolbox mcp 1` command would run a
   separate search. Skip it during the desktop measurement.

```bash
python3 -Bu task.py toolbox mcp create
python3 -Bu task.py desktop-toolbox mcp 1
```

3. The second command checks private DNS and denies anonymous MCP
   initialization before testing managed-identity discovery. It accepts
   only `learn___microsoft_docs_search`. It switches the disposable
   [Copilot MCP config](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)
   from the local hostname tool to [Foundry's versioned MCP endpoint](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/toolbox).
   It refuses an unexpected configuration. This preflight never invokes search.
4. Use the [isolated Mac profile](#reproduce-the-mac-agents-window-test)
   and start a **new** remote conversation on this task. Select **ACA
   private nano**. Request one search through `foundry` for a public
   documentation topic. Review the query and approve once. Verify the
   actual tool output in the Agents window. Correlate the remote process,
   private destination IP, model requests and Toolbox requests using
   sandbox timestamps. Reject a result with only model text.
5. Close the disposable session and remove the temporary SSH Include.
   For an ACI trial, `python3 -Bu task.py disconnect mcp` removes just the
   temporary client. This preserves the task, subject to idle suspension,
   disk and lease limits. The tested run used the same client removal and
   state update before these steps were packaged in the CLI. A later
   `resume` needs renewed permission to use the public hop. It can restart
   the developer container and restores the local stamp on reconnect.
   Re-enable the versioned MCP route explicitly for a subsequent test.
   This reconnect sequence has offline coverage only.
6. To revert the tool on a connected task, use
   `python3 -Bu task.py desktop-toolbox mcp 1 --off`. To suspend compute
   now use `python3 -Bu task.py stop mcp`. Both private endpoints continue
   to incur charges. Follow the [cleanup instructions](#cost-recovery-and-cleanup)
   separately when the resources are no longer needed.

## Earlier Mac hostname and build test · December 16, 2026

**Passed on VS Code 1.151.0.** In a signed-out, disposable Agents window,
we selected the SSH environment, the sandbox's `/workspace` folder and
**ACA private nano**. One conversation on branch `window` ran two turns.
Each tool was approved once. This run used the normal desktop interface,
without the standalone Agent Host diagnostic or optional Foundry Toolbox.

| Turn | Visible result | Remote Copilot connections and matching ACA POSTs (UTC) |
| --- | --- | --- |
| Read-only MCP | `session_stamp` returned the exact container hostname with the expected prefix. The prompt omitted the hostname. A separate pinned SSH connection verified it and branch `window`. | 14:03:49 and 14:05:12 |
| Remote terminal | Copilot ran `bash scripts/check.sh local` from the same conversation. SDK 10.0.404 built the sample with zero warnings and errors. The loopback app returned 401 for no token, 401 for a wrong token and 200 for a valid token. | 14:07:29 and 14:07:51 |

**Where did the model calls start?** For each of those four timestamps, a
socket observer in the .NET container saw the same Copilot process, a
child of Agent Host, connect to port 443 on the approved Foundry private
endpoint IP. ACA recorded a POST to the exact account and Responses path
in the same second. We compared process names, destination IPs and service
times without recording payloads or credentials. Foundry public network
access and local key authentication were disabled. The Mac resolved the
account name to a public address, while the sandbox used private DNS.
The Mac controlled the session. The remote Copilot process initiated inference.

Separate model checks at 13:58:22 and 13:58:29 UTC received 401 without
authentication and 200 with ACA's managed-identity header. The sandbox
ingress check also rejected anonymous and invalid-token WebSocket upgrades.
Ingress, model authentication and the loopback app have separate access checks.

The first turn recovered from an SSH reconnect. The signed-out profile
also reported a GitHub sandbox model-list error. ACA denied GitHub Copilot
API access. The selected Foundry model completed both turns.

**Limit.** The temporary client used a public Azure management connection
from the Mac. Only the client-to-sandbox ingress and sandbox-to-model
segments were verified private. Provisioning also contacted Azure APIs
and Microsoft download services. The SSH connection used temporary keys.
Keyless refers to model authentication.

## Earlier standalone Agent Host trial · December 16, 2026

| Check | Result |
| --- | --- |
| Task provisioning | The launcher created a new sandbox from the azure-dev disk, started the .NET 10 child with Docker and staged VS Code Server 1.151.0. It generated separate SSH client and host keys. |
| Private ingress | The temporary Azure client verified private DNS and rejected unauthenticated and bad-token upgrades before SSH. Its Entra identity is separate from the model identity. |
| Mac terminal | A fresh SSH session reached the non-root account in the expected container on branch `model`. .NET SDK 10.0.404 built the fixture without warnings. The sample returned 401, 401 and 200 for missing, invalid and correct credentials on loopback. |
| Foundry controls | Approved private endpoint and private A records for model and project. Account public access and local authentication both disabled. With the same request body, an unauthenticated POST returned 401 and a transformed POST completed with HTTP 200. |
| Copilot inference | The standalone **VS Code Agent Host** advertised provider `copilotcli` and one registered test model. Its Agent Host Protocol client ran inside the remote container over authenticated loopback. Copilot requested the sole test tool and returned its exact output, including the independently verified container hostname. The prompt did not contain that hostname. A second run through `task.py agent` passed. |
| Attribution | During the successful tool turn ACA logged two HTTPS POSTs to the account's `/openai/v1/responses` route, at 08:49:43 and 08:49:53 UTC on the service clock. Foundry request metrics also increased. No desktop model bridge was registered. These are separate from the earlier smoke requests. |
| MCP | The local stdio server exposed one read-only tool. A separate sandbox client also created Foundry Toolbox version 1, negotiated MCP, listed only `learn___microsoft_docs_search`, and successfully called it with a public sample query. The toolbox advertised additional protocol capabilities. We exercised only discovery and tool invocation after initialization. Copilot itself used the local tool in this test. |
| Lifecycle | Repeated `up` verified the same assignment. `stop` removed the temporary client and Azure reported Stopped. After disk resume the managed-identity check passed again and the tool returned the same container ID. The replacement client verified the original SSH alias, key, branch and hostname. The remote Copilot tool turn and separate Foundry Toolbox check both passed again. |

The standalone run used the [Agent Host Protocol](https://microsoft.github.io/agent-host-protocol/guide/getting-started).
An [earlier desktop test](MAC.md) used GitHub Copilot Fusion. The desktop
Foundry test above used a fresh sandbox and a separate account.

**Isolation scope.** The launcher starts the developer container and assigns
one sandbox per named task. The operator selected that task in the Agents
window. A new chat does not automatically provision a sandbox. VS Code
creation of the container from `devcontainer.json` is still unverified.

## Reproduce on the dedicated test foundation

Use the [private pair prerequisites](PAIR.md) and the default `acawss`
network, idle group, probe identity and budget. The scripts use a POSIX
controller, Python 3.12, Azure CLI with Bicep, the standalone `aca` CLI,
OpenSSH and the [pinned VS Code build](stage-code.sh). The Azure operator
needs permission to manage these test resources and scoped role assignments.
Confirm the selected subscription, East US 2 availability, Global Standard
quota and company policy before creating anything.

Start in `experiments/private-ingress`. Set `RG` and `SUBSCRIPTION` explicitly.
The following creates **billable** resources and uses a new random account
name. Keep these variables and the state directory until cleanup.

```bash
export FOUNDRY="acatask$(openssl rand -hex 5)"
python3 -Bu foundry_trial.py up
```

[The template](foundry.bicep) creates a dedicated delegated /23 subnet,
a private Foundry S0 account, its project, the model, an account private
endpoint and three private DNS zones and links. The helper creates the
sandbox group network connection and user-assigned managed identity. It
grants Cognitive Services OpenAI User on the disposable account. Add
`--tools` only for the separate Toolbox probe. That grants the optional
Foundry User role on the test project. The desktop test omitted it.
Do not reuse the template unchanged with shared DNS, overlapping subnets
or a shared group. The test role is scoped to the group identity, so other
operators with policy-edit rights in that group could use it. A production
design needs trust boundaries and per-workload authorization.

On an approved privately routed workstation, install the repository's
default adapter in the same interpreter and have wstunnel on PATH. Use
the authorized Entra user's **object ID** for the ingress rule.

```bash
python3 -Bu task.py up model --principal "$ENTRA_OBJECT_ID" --foundry "$FOUNDRY"
```

The Mac trial instead used this explicit alternative with the
[temporary client requirements and public boundary](MAC.md). Use this
only with approval for that public management hop. The client exits after
30 minutes and is removed on stop or teardown. Never retry a failed direct
connection by silently changing transports.

```bash
python3 -Bu task.py up model --temporary-aci --foundry "$FOUNDRY"
```

`up` allocates, checks the ingress policy, runs the negative and positive
model tests, configures MCP, connects and checks the pinned SSH host and
checkout. `--stage-only` pauses before model and client setup. Continue with
`python3 -Bu task.py connect model`. Use different task names for different
sessions. The experiment permits two tasks per private local state directory.
A lock serializes changes on that controller. There is no distributed lock.

```bash
python3 -Bu task.py status
# For the desktop test, go to the Agents window steps before stopping.
# Optional standalone diagnostic, outside the desktop measurement period
python3 -Bu task.py agent model
# Optional independent Foundry Toolbox check, with --tools during setup
python3 -Bu task.py toolbox model create
python3 -Bu task.py toolbox model 1  # use the returned version
python3 -Bu task.py stop model
python3 -Bu task.py resume model
```

The cold test exposed a separate failure in temporary client provisioning.
The first replacement reused a deleted ACI deployment name. Azure still
reported Creating after five minutes, and the local Azure CLI timed out.
This does not establish a cause. The launcher now uses a fresh client name
on resume, keeps the sandbox's SSH alias and keys, and allows more time
for Azure. An interrupted `connecting` phase can be retried with `resume`.
Check outstanding deployments first. That recovery replaces the tagged
temporary client and restarts the .NET child, so active processes can stop.
The project files remain on the same disk. This recovery succeeded in the trial.

## How the two authentication steps work

* **Into the workspace.** The launcher's only sandbox port is HTTP 8080
  behind private HTTPS ingress. Entra restricts the tenant and object ID.
  wstunnel may reach only loopback SSH. SSH verifies both the host pin and
  the separate task key. Neither the model nor the MCP server listens on
  a sandbox ingress port.
* **Out to the model.** The
  [sandbox VNet connection](https://sandboxes.azure.com/docs/sandboxes/sandbox/vnet)
  reaches the account private endpoint. With full TLS inspection, ACA
  removes `api-key` and sets a managed-identity bearer for POST to the
  exact model hostname and `/openai/v1/responses`. The client trusts the
  verified sandbox CA inside the disposable child. Keep the CA off the
  workstation. The launcher checks local auth and public access before
  sending the smoke test. See [Entra inference authentication](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/how-to/managed-identity)
  and `aca sandbox egress schema` for the installed proxy schema.
* **Tool access.** The [stdio server](session_mcp.py) accepts no tool
  arguments, paths or commands. The optional [Foundry Toolbox](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/toolbox)
  check briefly adds POST access scoped to the test toolbox and uses the
  AI service audience. It restores the model-only rule afterward. Run
  setup and Toolbox tests only on a trusted disposable sample before
  introducing arbitrary workloads. Code in the same sandbox can exercise
  the routes allowed by the proxy. Do not treat the identity as a
  credential bound to a specific Linux process.

The model smoke test neither requires nor exports a Microsoft account
token. In the [diagnostic](agent-check.cjs), `requiresCredential: false`
tells the host that its client need not supply a provider secret. Foundry
still requires authentication. The Agent Host accepts a separate transient
connection token on loopback, which stays in a mode-restricted temporary
directory. The diagnostic has one tool permission. It fails on another
tool or a hostname mismatch. The AHP BYOK registration format is specific
to the tested VS Code build and may change.

## Reproduce the Mac Agents window test

[VS Code's experimental remote provider settings](https://code.visualstudio.com/docs/agent-customization/model-providers)
can share provider credentials with connected hosts. Use an isolated, empty
profile and extensions directory. Keep the regular profile unchanged. The
[profile generator](trial_profile.py) refuses to overwrite an existing
profile. It sets `chat.agentHost.byokModels.enabled` and
`chat.agentHost.byokModels.directEndpoints.enabled` to true. It supplies
one custom Responses model with tool calling, streaming and thinking enabled.
There is no `apiKey`, placeholder or Authorization header in that profile.

The URL is `https://<account>.services.ai.azure.com/openai/v1/responses`.
That DNS name resolved to the private endpoint from this sandbox. Use the
same host and path in [the ACA rule](model.py) and the provider. In this
build a placeholder API key can prevent direct registration, and the
`.openai.azure.com` hostname can select Azure account authentication.
The documented remote feature expects public HTTPS endpoint names.
This private DNS and proxy combination is an observed result on the pinned
build. Recheck it on upgrade.

With the task running, expose just its generated SSH config for discovery
with a temporary top-level `Include` in the Mac SSH configuration. Save
the original fingerprint first. Verify the alias with `ssh -G`, including
strict host checking, the generated ProxyCommand and no agent forwarding.
Use a separate identifier for each task. The commands above use `model`
as the example name. The hostname trial used `window`. The Toolbox trial used `mcp`.

```bash
trial=$(mktemp -d)
python3 -B trial_profile.py "$trial/profile" "$FOUNDRY"
code --agents --new-window --user-data-dir "$trial/profile" --extensions-dir "$trial/extensions"
```

1. Confirm the isolated window is signed out. Choose the SSH alias printed
   by `up`, then `/workspace`, folder isolation and **Manual permissions**.
   Check the branch matches the task. Worktree mode previously tried to
   create `/workspace.worktrees` outside the writable folder. Only proceed
   if the selected Copilot model is **ACA private nano**. If automation
   targets the regular profile, stop and switch to the disposable instance.
2. Before submitting, record the approved endpoint IP, private DNS result
   and baseline ACA egress decisions. Observe the remote user's outbound
   TCP sockets to that IP on port 443 in the developer container. Record
   time, destination IP, process and parent only. Keep other inference clients idle.
3. Ask Copilot to call only `session_stamp` from `aca` with no arguments
   and return its exact text. Allow that tool once. Strip the `ACA-` prefix
   and compare the result to `hostname` from an independent pinned SSH session.
4. In the same chat ask Copilot to run only `bash scripts/check.sh local`
   from `/workspace` and report SDK, build and loopback auth results.
   Approve only that command once. Check for 401, 401 and 200.
5. Match Copilot's private connections to the account's POSTs in
   `aca sandbox egress decisions` and compare with Azure Monitor request
   counts. A model name in the picker alone cannot establish origin.
   Treat missing or ambiguous process evidence as inconclusive.
6. Quit the isolated profile, remove only the temporary SSH Include and
   verify the original fingerprint. Restore the usual editor if closed.
   Delete the disposable profile and extensions after the instance exits.
   Follow the Azure cleanup below, including after failed attempts.

### Standalone diagnostic notes

The CLI initially failed to check its server version under default deny.
The diagnostic now points the separate CLI cache at the pinned staged
server on first use. During development we temporarily allowed the Microsoft
version check and matching download, then returned to the model-only rule
before inference. A cold rerun with the separate download cache removed
and only the pinned stage available also passed. Check server and CLI
fingerprints before upgrading.

## Cost, recovery and cleanup

[Global Standard pricing](https://azure.microsoft.com/en-us/pricing/details/azure-openai/)
is usage based. The template deploys GPT-5 nano with capacity 60. This is
a throughput setting, not a spending limit. Global Standard does not promise
in-region processing. Other charges include running sandbox compute,
retained storage, ACI, two private endpoints, DNS and traffic.
[Budget alerts](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets)
can lag and do not shut resources down. Monitor the subscription and
delete test resources promptly.

Azure Monitor reported the following usage for the two earlier trials.
The later Toolbox test reused the desktop deployment. Its separate
measurement interval is documented [above](#mac-agents-to-foundry-toolbox).

| Trial | Model requests | Processed prompt tokens | Generated tokens |
| --- | ---: | ---: | ---: |
| Desktop, including the successful preflight | 5 | 104,631 | 2,826 |
| Earlier standalone, including setup and retries | 10 | 107,097 | 4,700 |

The desktop egress log also recorded the rejected preflight. These counters
include harness overhead. The final bill depends on cached input, contract
pricing and the other resources.

The default lease is 60 minutes from allocation, with a maximum of 90.
The state directory under `~/.local/state/aca-tunnel` contains **private
SSH keys**. Keep it private, local and outside Git. To override it, use
the same `--state-dir` before every subcommand. Expiry rejects a new
connection via the controller. It does not terminate an existing SSH
session or run a background job. Invoke `task.py reap` to remove expired
disposable tasks. The sandbox manifest also requests idle suspension
after 15 minutes and auto-deletion after 24 hours. Neither cleans up the
other Azure resources. `stop` preserves the disk and endpoint.

Save wanted work before deleting the sandbox. These commands delete the
task workspace, keys, temporary client, last task endpoint and disposable
Foundry resources. The shared foundation and budget stay in place.

```bash
python3 -Bu task.py down model
python3 -Bu task.py status
python3 -Bu foundry_trial.py down
```

After an interruption, inspect `status`, the matching trial label,
deployment outputs, resource tags and active clients. If ownership,
resource inventory or pins differ, stop and reconcile them. Never delete
a resource group to clear a failed trial. A partial Foundry deployment or
teardown can require individual cleanup of the remaining tagged resources.
Verify role assignments, sandbox identity and network attachment, account,
private endpoints, DNS links, zones, client and subnet independently.
Account deletion is soft deletion where supported. Do not purge it.

**Still open.** A corporate workstation with private routing, an IDE
lifecycle hook, concurrent keyless sessions, a connected
Foundry model with a customer-managed VNet backend, and a wholly private
MCP backend each need separate validation. This trial used a public first
hop, public Azure management and setup services, and a public Microsoft
Learn backend for the optional tool. No Dev Tunnel relay carried traffic.

### Lifecycle observations

**Earlier standalone trial.** The final readback showed zero sandboxes, temporary clients, trial private
endpoints, matching active Foundry resources, trial subnets, model DNS
zones or trial role assignments. The sandbox group retained disabled
public access. The original SSH configuration fingerprint matched,
and the disposable local profile, key directory and SSH Include were gone.
The shared foundation and monthly USD 50 budget remained. All four actual
spend alerts (20%, 50%, 80%, 90%) and the forecast alert (80%) were
enabled. Billing had not settled at cleanup.

**Earlier desktop hostname trial.** The combined `foundry_trial.py up` command succeeded
without `--tools`. The original workspace and temporary Azure client were
removed. The SSH configuration matched its original fingerprint, the
disposable profile was removed and both regular VS Code windows reopened.
Foundry teardown stopped partway through to retain the deployment for
additional tests. The model, account, project and subnet survived. The
original private endpoints and model identity did not. A deployed model
alone cannot accept private requests. Recheck DNS, both endpoints, network
attachment and scoped identity before the next trial. The original task
alias and keys cannot be reused.

**Subsequent Toolbox trial.** We matched the test tags and deployment
outputs, reviewed Bicep changes and restored only the missing private
endpoint, DNS zone and links, network attachment, test identity and grants.
The retained account, project, model and subnet were reused. The ACI
client took about nine minutes to start. We removed it after the search.
Readback showed zero temporary clients, approved private endpoints for both
ACA and Foundry, the sandbox running and public access disabled. The SSH
configuration fingerprint matched. The temporary desktop profile was
removed and the regular Agents and editor windows reopened. The named task
state and private resources were retained for follow-up tests. The monthly
USD 50 budget and all five alerts remained enabled. There is no automatic
end-of-day cleanup of endpoints, DNS or Foundry.

## Local checks

Run these from this directory. The private-ingress suite passed 37 tests,
including the lock, host pin, identity scope, client replacement, profile
isolation and tool restrictions. Node syntax, shell syntax, Ruff and Bicep
compilation also passed.

```bash
python3 -B -m unittest discover -q
node --check agent-check.cjs
bash -n agent-check.sh
az bicep build --file foundry.bicep --stdout >/dev/null
```

An earlier repository run passed 114 tests. The two macOS OpenSSH integration
tests reproduced the [existing audit-session issue](MAC.md#local-verification).
We kept them enabled. The Linux SSH trial above passed separately.
