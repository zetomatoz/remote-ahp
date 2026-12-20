# Experiment D · Copilot calls Foundry and Toolbox as the user

## How Experiment C worked

**Yes, C relied on ACA egress proxy injection.** There were two separate
jobs. The signed-out Agents window controlled Copilot in the sandbox over
SSH. The signed-in Mac Azure CLI obtained a short-lived user access token.
Only ACA's egress proxy added that token to requests leaving the sandbox
for Foundry. The token did not go in the prompt, workspace, SSH stream,
model settings or MCP settings.

```mermaid
flowchart TB
  mac["Mac · VS Code Agents"] -->|"Encrypted SSH via public Azure management"| aci["Temporary Azure client"]
  aci -->|"Private Link · authenticated WebSocket"| agent["ACA sandbox · remote Copilot<br/>in the .NET container"]
  agent -->|"1. Ask the model<br/>3. Send tool result"| egress["ACA egress proxy"]
  agent -->|"2. Read hostname"| stamp["Local MCP tool · session_stamp"]
  cli["Mac · signed-in Azure CLI"] -.->|"User token"| secret["Temporary ACA group secret"]
  secret -.->|"Add Authorization header"| egress
  egress -->|"Private Link"| model["Foundry · GPT-5 nano"]
```

[Experiment C](AGENTS_USER.md) recorded two model calls attributed to the
signed-in Entra user, totaling 54,066 tokens. Its tool ran inside the
developer container. The result proved neither access to a remote MCP
server nor the caller identity at that server.

## What changed in D

The same remote Copilot process now uses a versioned Foundry Toolbox.
Each of the two private routes has its own user token for its own audience.

![VS Code Agents on the Mac uses a temporary Azure client to reach one ACA sandbox. Copilot runs in the .NET container and calls private Foundry. The initial ACI connection and downstream Learn search use public endpoints.](../../docs/foundry-overview.svg)

The Mac used the public exec endpoint of a temporary Azure Container
Instance (ACI) in the test network. The client's managed identity
authenticated at sandbox ingress over Private Link. The developer's
SSH session reached the .NET container through that connection.

### Request sequence

![Copilot discovers Toolbox, gets the developer’s approval and runs one Learn search. The turn includes three model calls and 14 MCP requests.](../../docs/foundry-pipelines.svg)

The arrows group related messages. Copilot made the model and MCP
requests. Toolbox contacted Microsoft Learn over public HTTPS. This test
verifies the user's identity up to Toolbox. A protected downstream MCP
server would require its own authorization test.

### Egress proxy injection

![The Mac controller stores two Entra tokens in a temporary group secret. ACA injects one per matching route. Foundry records the same developer on both routes.](../../docs/foundry-keyless.svg)

The controller used the Mac's Azure CLI sign-in. It stored two delegated
access tokens in a temporary group secret. Both matched the same developer.
ACA selected the credential by host, method and exact path.

| Route on the private Foundry hostname | Entra audience | User permission used |
| --- | --- | --- |
| `POST /openai/v1/responses` | `https://cognitiveservices.azure.com` | Cognitive Services OpenAI User on the test account |
| `POST /api/projects/agent-test/toolboxes/aca-check/versions/1/mcp` | `https://ai.azure.com` | Foundry User on project `agent-test` |

Both rules remove any API key header and replace Authorization. No rule
uses a managed identity for Foundry. The private client still authenticates
to **sandbox ingress** separately. The proxy matches the HTTP method, host
and path. It cannot distinguish individual JSON-RPC methods or prompts.
The pinned Toolbox version exposes only the read-only Learn search.

## One access token per audience, reused across requests

The [trial controller](toolbox_user.py) asks the Azure CLI for one token for
each audience when it opens the grant. Both are scoped to the signed-in user.
The CLI can return an unexpired cached token. ACA looks up the same two
secret values for every matching request. It does not acquire a new token
for each HTTP message. Preflight is a separate, Toolbox-only grant.

During this desktop turn the proxy reused one model token for **3 requests**
and one Toolbox token for **14 MCP messages**. Removing the rules and group
secret stops proxy reuse. It does not revoke an already issued Entra token.
An expired token needs replacement. This proof of concept does not renew
tokens or perform an OAuth on-behalf-of exchange.

## Observations · December 16, 2026

**Passed on VS Code 1.151.0.** One fresh sandbox hosted the new session.
Both previous test sandboxes were stopped and retained. We chose the remote
SSH environment, `/workspace`, branch `tooluser`, Copilot, manual
permissions and **ACA private nano** in a separate signed-out profile.
The unrelated GitHub sandbox model picker reported a loading error.

1. The development container resolved the private Foundry hostname to its
   approved private endpoint address. Public access and API key authentication
   were disabled. Anonymous calls to both routes returned **401**. With only
   the user's existing model permission, Toolbox returned **403**. After
   adding [Foundry User on the project](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/toolbox)
   and waiting several minutes, discovery returned the one approved tool.
   The discovery script never ran a search. We removed its temporary
   secret before the desktop test.
2. We asked Copilot to run one search for “Azure Container Apps sandbox
   ingress exposed ports private endpoints” and approved that request once.
   The UI returned [Azure Container Apps Sandboxes overview](https://learn.microsoft.com/azure/container-apps/sandboxes-overview#key-concepts).
   Copilot also used its local `view` tool to read the saved result.
   The remote session recorded one successful search from 18:59:49.264
   through 19:00:05.769 UTC, then a read of that same temporary output
   path. The file itself was gone at follow-up.
3. A socket observer in the developer container saw 12 connections to the
   Foundry private IP on port 443, all from the same Copilot process under
   Agent Host. Connection counts differ from HTTP message counts.
   After the preflight watermark ACA logged only the two expected routes,
   with **3 model POSTs and 14 MCP POSTs**. The MCP count includes connection
   setup and discovery. It represents **one** logical search, confirmed
   by the remote tool start and completion events and the desktop UI.
4. In the isolated 18:59:09–19:00:30 UTC window the account's
   `RequestResponse` records reported the signed-in user on **all 17**
   successful HTTP requests. Each of the 14 Toolbox records had a unique
   correlation ID and matched the versioned MCP path. The managed identity
   matched none. The project metric `ToolboxCallToolCalls` returned no
   datapoints when checked. We used the account logs and agent events.

### Match the two different identity fields

| Account operation | Property that matched the Entra user | Verified requests |
| --- | --- | ---: |
| `create-response` | `properties_s.callerObjectId` | [3 model requests](attribution.kql) |
| `Projects_Wildcard_Post` on the pinned MCP path | `properties_s.objectId` | [14 Toolbox POSTs](toolbox_user.kql) |

Parse `properties_s` as JSON. The Toolbox rows had an empty
`callerObjectId`. A report keyed only on that field would miss all
14. These are observed fields on this account, not a guaranteed schema.
The 14 sorted service request times, interpreting `requestTime` as UTC
.NET ticks, matched ACA POST timestamps within 7.5 ms. This compares two
sequences, without a shared HTTP request ID across ACA and Foundry.

| Sandbox model POST, UTC | Input | Cached input | Output |
| --- | ---: | ---: | ---: |
| 18:59:45.134 | 25,769 | 0 | 769 |
| 19:00:05.802 | 26,755 | 26,368 | 340 |
| 19:00:11.006 | 32,093 | 27,008 | 480 |
| **3 requests** | **84,617** | **53,376** | **1,589** |

**86,206 tokens in total.** The input count includes cached input. The
Agents window, the remote usage events and Foundry agreed. Each successful
`create-response` had a matching remote token pair and time and joined to
one `AzureOpenAIRequestUsage` row via Foundry correlation ID. Ingestion
lagged the session by several minutes. The model count includes the
tool context. It is separate from MCP request counts.

## Show the private Toolbox from a Mac

A browser can load the Foundry project shell and still get **403 Public access
is disabled** when it asks for toolboxes. That response does not establish
whether a toolbox exists. The ACI runs an SSH transport with its own ingress
identity. It does not route Safari to Foundry. For the actual Tools page,
use a browser with [private routing and DNS](https://learn.microsoft.com/en-us/azure/foundry/how-to/configure-private-link),
for example on a VM in the VNet.

For an operator-led demo, keep public access disabled.

1. **Show a previous run without a sandbox.** In the dedicated Log Analytics
   workspace, run [the presentation query](toolbox_demo.kql) in KQL mode.
   Include the selected UTC interval in the time picker. This aggregates HTTP
   requests for one versioned path. Only the agent events can establish one
   logical tool invocation. The [report](toolbox_report.py) checks both the
   user and the events using the private evidence directory for that run.
2. **Show the current tool from inside the .NET child.** After the approved
   `connect`, the existing `preflight` command checks private DNS, initializes
   MCP and runs [tools/list](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/toolbox).
   It displays the path and tool name only if the response matches the one
   approved tool. It never calls Learn. This uses a temporary Toolbox-only
   secret and changes egress until the check finishes. Keep it separate
   from the agent turn.
3. **Show the live approval.** Choose the remote folder and manual permissions,
   ask for one Learn search and allow it once. Show the result and end the
   grant. After ingestion, verify the turn using its own evidence and times.
   The Mac script [install](toolbox_user.py) obtains the two user tokens via
   [user_token](attribution.py) and writes the temporary bundle to ACA via stdin.
   The tunnel provides connectivity. The egress proxy authenticates the requests.

### Optional manual replay with three stopped experiments retained

This operator path is tested offline. Start with a **new** private
`TRACKDIR` and the existing, separately protected `TRIALDIR`. Do not
reuse the expired lease or an old agent transcript. The new task is allowed
alongside exactly the three disconnected or stopped temporary-client records
`mcp`, `delegated` and `tooluser` for the same private Foundry account.
All sandboxes in the group must be idle. Use only on the dedicated test
foundation with the approvals and variables described below.

```bash
python3 -Bu task.py --state-dir "$TRIALDIR" up tooluser-demo --minutes 90 --stage-only --retain-stopped --temporary-aci --foundry "$FOUNDRY"
```

Staging creates billable compute and prepares the sample. To show the
[portal lifecycle](https://sandboxes.azure.com/docs/sandboxes/sandbox/lifecycle),
stop and resume **only this newly staged ID** before connecting. If disk
resume left the child exited, use `docker start acawss-dotnet` from the
sandbox host shell. Verify the branch is `tooluser-demo` in `/workspace`.

```bash
# Terminal A. Starts the temporary public management hop, then a Toolbox-only grant.
python3 -Bu toolbox_user.py connect --task tooluser-demo
python3 -Bu toolbox_user.py preflight --task tooluser-demo
# Wait for the secret removal confirmation before opening the isolated profile.
python3 -Bu demo_window.py
```

The helper uses the standard macOS VS Code install, a private profile and
extensions directory under `TRACKDIR`, and a temporary SSH Include. Keep
it open. Start the grant in terminal B using the same exported variables.
Wait for the active message before selecting the printed SSH alias in the
signed-out window. Follow the prompt and approval flow below.

```bash
# Terminal B
python3 -Bu toolbox_user.py trial --task tooluser-demo &
grant_pid=$!
```

After the result, use the same terminal B to end the grant immediately.

```bash
touch "$TRACKDIR/end-grant"
wait "$grant_pid"
```

Check cleanup and negative tests. If recovery is needed use
`python3 -Bu toolbox_user.py recover --task tooluser-demo` with this
evidence directory. Quit only the isolated window, press Return in A to
remove the SSH Include, and stop the named demo ACI and sandbox. Keep
evidence private and retire the disposable profile after exit. Run
`python3 -Bu toolbox_report.py` after ingestion. Do not use generic
reconnect or cleanup commands on retained runs. They can change the
identity flow or delete resources.

## Reproduce the test

Use the [C setup](AGENTS_USER.md#repeat-with-the-dedicated-test-setup)
for environment variables, a new private evidence directory and the
dedicated test group. Use the existing approved project and read-only
version 1, with no other active sandbox or concurrent project traffic.
The local operator needs the signed-in Azure CLI and permission to manage
the sandbox group secrets. Verify the project roles and enable the two
account [diagnostic categories](https://learn.microsoft.com/en-us/azure/foundry/how-to/diagnostic-logging)
only with approval. The steps below create billable resources and require
explicit approval for the public first hop and temporary secret storage.

```bash
python3 -Bu task.py --state-dir "$TRIALDIR" up tooluser --minutes 90 --stage-only --temporary-aci --foundry "$FOUNDRY"
python3 -Bu toolbox_user.py connect
python3 -Bu toolbox_user.py preflight
```

For this run we also supplied `--retain-stopped` to `up` because the
two prior assignments were stopped. The flag checks both assignments and
requires the group to be idle. Do not resume either prior workload during a grant. For a new trial use fresh state with no existing `tooluser`.
If the preflight returns 403, confirm the project access, wait for
propagation and rerun only the preflight. Check that no pending bundle
remains between retries.

Prepare the [disposable profile and SSH alias](KEYLESS.md#reproduce-the-mac-agents-window-test).
Before connecting the Agents window to the remote host, run the following
in a dedicated terminal and wait for the active grant message.

```bash
python3 -Bu toolbox_user.py trial
```

Select the verified alias and request the single public search described
above. Approve only that query. Right after the answer, end the grant in
a second terminal using the same environment.

```bash
touch "$TRACKDIR/end-grant"
# Wait for the controller's removal and negative checks, then for log ingestion.
python3 -Bu toolbox_report.py
```

The [report](toolbox_report.py) checks [remote tool events](toolbox_events.py),
ACA egress, project POSTs and [model records](agents_evidence.py).
Retry the report alone if records arrive late. The socket observer was an
additional check in this run. It is outside the replay script.

## Scope and end state

* [ACA egress inspection](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress)
  supplies the credentials. The remote tool and model configurations contain
  no API key or user token. Operators with secret access could use the token
  while present. Any process in this trusted sandbox could trigger a matching
  request during the grant. The test does not bind access to one process or
  provide production multi-user isolation.
* The local eight-minute timer is a fallback while the controller is alive.
  If interrupted, check `pending-bundle` immediately and use
  `python3 -Bu toolbox_user.py recover` on the same task. If the controller
  is unavailable, remove the named secret and restore deny-all directly.
* Both routes returned **401** after the temporary bundle was deleted.
  The final policy denied all egress. We stopped the public-hop client,
  removed the disposable profile, restored the original SSH configuration
  and reopened the normal editor. For this test we retained Azure resources,
  logging and the project-scoped Foundry User role. Retained resources can
  still incur charges. Reconnecting via the public hop requires new approval.
