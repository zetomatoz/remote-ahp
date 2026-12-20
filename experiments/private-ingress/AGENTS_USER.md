# Experiment C · User-attributed inference from VS Code Agents

**Passed on December 16, 2026.** One Copilot turn from the Mac's VS Code
Agents window made two streaming requests from a dedicated ACA sandbox.
The private Foundry account attributed both to the signed-in Entra user.
The caller ID differed from the group's managed identity. No model API key
was configured. This is a single-session result on VS Code 1.151.0.

```mermaid
flowchart LR
    mac["Mac · signed-out Agents window"] -->|"Encrypted SSH over the approved public management hop"| client["Temporary Azure client"]
    client -->|"Entra ingress and Private Link"| agent["One ACA sandbox<br/>Copilot in the .NET container"]
    agent -->|"POST /openai/v1/responses"| proxy["ACA egress proxy"]
    cli["Mac · signed-in Azure CLI"] -->|"Temporary delegated bearer"| bundle["Sandbox group secret"]
    bundle -->|"Set Authorization on this route"| proxy
    proxy -->|"Private Link"| model["Foundry · GPT-5 nano"]
    model --> logs["RequestResponse and AzureOpenAIRequestUsage"]
    agent -->|"Read-only session_stamp"| tool["Local MCP tool"]
```

One short-lived user token covered both model requests in this turn.
[Experiment D](TOOLBOX_USER.md) replaces the local tool with Foundry
Toolbox and reuses a second token for that separate audience.

## The challenge and the evidence

The operator selected the remote SSH alias, `/workspace`, branch
`delegated`, Copilot, manual permissions and **ACA private nano**. The
prompt asked for one read-only `aca.session_stamp` call with no arguments
and only its text result. It did not include the expected hostname. We
approved the tool once. The returned value matched the independently
verified development container hostname. The tool was local to the
sandbox. [Foundry Toolbox](KEYLESS.md) was outside this test.

| ACA POST time, UTC | Remote Copilot step | Input | Cached input | Output | Foundry caller |
| --- | --- | ---: | ---: | ---: | --- |
| 18:28:39.337 | Request the tool | 25,471 | 0 | 1,484 | Signed-in user |
| 18:28:52.768 | Answer after the tool | 26,974 | 26,880 | 137 | Same user |
| **2 calls** | **One turn** | **52,445** | **26,880** | **1,621** | **2 matches** |

**54,066 total tokens.** Cached tokens are a subset of input. Each inference
received agent context in addition to the visible prompt. The sandbox's
Copilot usage events, the Agents response details and Azure Monitor token
metrics agreed. These counts alone do not determine the bill.

1. **Origin.** Remote Copilot recorded two Responses API usage events.
   We estimated each start by subtracting the reported duration from the
   event time. ACA recorded the corresponding HTTPS POSTs 44 ms and 19 ms
   later, respectively. Both used the exact private account hostname and
   path. The sandbox's DNS result matched the approved private endpoint
   NIC. No other host was allowed in the measurement interval.
2. **Identity.** For each call, Foundry's HTTP 200 `RequestResponse` row
   matched the expected deployment, the user's Entra object ID, the
   distinct input/output pair and the end time within 200 ms. A separate
   [KQL query](attribution.kql) returned two requests and 54,066 tokens
   for that user during 18:28:00–18:29:20 UTC.
3. **Usage.** Both Foundry correlation IDs joined to the corresponding
   `AzureOpenAIRequestUsage` rows with exact token pairs and cache counts.
   These records arrived later. Their timestamps are unsuitable for
   identifying the instant Copilot initiated the call.
4. **Controls.** A direct request from the developer container returned
   HTTP 401 before injection and again after removal. Neither control
   was included in the two successful model calls. The temporary ingress
   client also checked missing and invalid ingress credentials.

The first socket observer and optional Node response listener produced no
usable rows. The Copilot runtime lacked the listener. We removed both
observers. The link from Copilot to ACA to Foundry uses isolated timing
and distinct token pairs. We only have exact service-ID joins **between
the two Foundry categories**. The first audit also counted 46 setup
requests, including the image and server downloads. They ended before
18:23 UTC. We corrected the audit to start after the anonymous preflight
and replayed it on the recorded traffic. No extra inference was needed.

## Boundaries and cleanup

* The Mac used a temporary public Azure management hop to reach a private
  client. The sandbox exposed only Entra-protected ingress over Private
  Link. The model calls used the sandbox's VNet connection and private
  Foundry endpoint. Public Foundry access and local key auth were disabled.
* The Azure CLI obtained a user access token for Cognitive Services.
  [ACA egress injection](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress)
  used a temporary group secret and inspected TLS. No model token was
  placed in the VS Code profile or supplied to the agent process.
  This is delegated token injection, with the [group access and replay
  risks from Experiment B](SANDBOX_USER.md). Operators with secret access
  could use the bearer while present. There was no OAuth OBO exchange,
  refresh, per-process authorization or multi-user isolation test.
* After the turn we removed the transform and secret, confirmed zero group
  secrets and deny-all egress, stopped the temporary client and retained
  the Azure resources with their existing lifecycle policies. The isolated
  profile was removed and the regular editor reopened. The SSH config
  matched its original hash. Foundry diagnostic collection remains active.
* [Microsoft's logging guidance](https://learn.microsoft.com/en-us/azure/foundry/how-to/diagnostic-logging)
  describes the caller and token fields. Earlier [direct](ATTRIBUTION.md)
  and [sandbox](SANDBOX_USER.md) runs had missing caller records. This
  success does not establish that logging is complete for all sessions.

## Repeat with the dedicated test setup

Use the existing private foundation, one trusted test group with no other
running sandbox, an approved temporary hop and explicit permission for
short-lived group token storage. Start with a new task and empty owner-only
evidence directory outside Git. Set `RG`, `SUBSCRIPTION`, `FOUNDRY`, `LA`,
`TRIALDIR` (the task controller's state directory) and `TRACKDIR` (new
evidence directory). Use the same exported variables in each shell.
The launcher expects the dedicated East US 2 test environment.

```bash
umask 077
mkdir -m 700 "$TRACKDIR"
export FID="$(az cognitiveservices account show -g "$RG" -n "$FOUNDRY" --query id -o tsv)"
python3 -Bu task.py --state-dir "$TRIALDIR" up delegated --minutes 90 --stage-only --temporary-aci --foundry "$FOUNDRY"
python3 -Bu agents_connect.py
```

[The bootstrap](agents_connect.py) starts the transport separately from
the managed-identity setup. Follow the [isolated desktop steps](KEYLESS.md#reproduce-the-mac-agents-window-test)
for the new alias. Verify the profile and workspace first. Use only a
fresh session with the built-in test MCP tool and no concurrent traffic.

```bash
python3 -Bu agents_user.py grant-for-session
```

Once the controller reports the grant is active, submit the challenge.
End access immediately after the result from a second shell with
`touch "$TRACKDIR/end-grant"`. The controller waits up to six minutes,
then attempts removal. This is a local timer. It cannot guarantee
deletion if the Mac or network fails. Check for `pending-bundle` and use
`python3 -Bu agents_user.py recover` while the task is reachable, or have
an administrator remove that exact bundle and restore deny-all immediately.

The [usage reader](agents_usage.py) extracts only timestamps, model checks
and counters from the fresh remote session. The [report](agents_evidence.py)
requires two distinct, time-aligned POSTs and two unique matching Foundry
records in each category. Run `python3 -Bu agents_evidence.py` once logs
arrive. Repeat the report alone if necessary. Keep the private comparison
window free of other model calls. Close the test profile, restore SSH
discovery and stop the test client after the run. The normal launcher
uses managed identity on reconnect. A new delegated trial needs a fresh
explicit grant.
