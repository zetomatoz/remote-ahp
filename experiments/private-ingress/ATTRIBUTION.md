# Experiment A · Can Foundry attribute usage to an Entra user?

**Yes for the four calls made after logging became active.** Foundry
recorded the signed-in user's Entra object ID and exactly **177 tokens**
across four requests from the Mac. The first four successful calls were
missing from the diagnostic logs. Verify that a probe appears with the
expected caller before measuring usage on a new logging destination.

This was a direct Responses API test. The [remote Agents trial](KEYLESS.md)
used a sandbox managed identity. [Experiment B](SANDBOX_USER.md) tested
user-token injection on outbound sandbox requests. [Experiment C](AGENTS_USER.md) then matched both model calls in a remote
VS Code Agents turn to the signed-in user.

```mermaid
flowchart LR
    mac["Mac · Entra user<br/>TLS client"] -->|"Approved public Azure management hop<br/>Encrypted TLS records"| aci["Temporary VNet client<br/>No identity or listening port"]
    aci -->|"Private Link · port 443"| model["Existing private Foundry<br/>GPT-5 nano"]
    model -->|"Diagnostic settings"| logs["Dedicated Log Analytics workspace"]
    mac -.->|"Compare request IDs, caller and token counts"| logs
```

The Mac verifies the certificate for the full account hostname before
sending a delegated bearer token to Foundry. The [temporary Azure client](attribution_hop.py)
checks private DNS against a single preselected IP and forwards encrypted
bytes. The existing ACA sandbox and its managed identity are outside this
test path. The first hop and Azure control-plane services use public
endpoints. Foundry has public access and local API key authentication disabled.

## Live observations · December 16, 2026

The Mac sent eight successful synthetic requests to the existing private
GPT-5 nano deployment. It checked the signed-in user, tenant and token
audience and verified the Foundry hostname over TLS 1.3. The request times
below come from the service's HTTP Date headers.

| UTC | Caller and test | HTTP | Input tokens | Output tokens |
| --- | --- | --- | ---: | ---: |
| 15:05:00 | Anonymous control | 401 | — | — |
| 15:05:07 | Entra user before inference grant | 401 | — | — |
| 15:19:49, 15:20:27, 15:22:59 | Entra user retries | 401 | — | — |
| 15:23:13 | Entra user, single | 200 | 11 | 20 |
| 15:23:33 | Entra user, batch 1 | 200 | 11 | 20 |
| 15:23:40 | Entra user, batch 2 | 200 | 22 | 19 |
| 15:23:43 | Entra user, batch 3 | 200 | 38 | 19 |
| 15:50:34 | Entra user, follow-up after client restart | 200 | 11 | 20 |
| 17:32:28 | Entra user, verification 1 | 200 | 17 | 19 |
| 17:32:31 | Entra user, verification 2 | 200 | 28 | 19 |
| 17:32:35 | Entra user, verification 3 | 200 | 44 | 19 |
| **Completed** | **8 requests** | | **182** | **155** |

The initial user had Azure Owner access but received `PermissionDenied`.
At 15:19:24 UTC we assigned the signed-in user
[Cognitive Services OpenAI User](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/ai-machine-learning#cognitive-services-openai-user)
on this test account only. The role includes the Responses API. The grant
has no automatic expiry. No role change was made on the project, resource
group, subscription or sandbox identity.

Three retries with the `https://ai.azure.com` audience were denied. The
eight successful requests used `https://cognitiveservices.azure.com`, the
same audience as the managed identity trial. Both time since the role
grant and the audience changed, so the test does not isolate the cause.
The original four responses accounted for 160 tokens (82 input, 78 output).
We stopped the temporary client and started the same group for one more
probe while waiting for the new logging destination. That call added 31
tokens and was the first to appear with caller attribution. The 45-minute
client had exited by the next connection attempt, before inference. We
restarted the same group and sent a distinct three-request verification
batch (146 tokens). All eight successes reported zero cached input tokens.
We excluded the five HTTP denials and the failed connection.

### What the service independently confirmed

| Source | Successful requests | Input | Output | Total | Attribution |
| --- | ---: | ---: | ---: | ---: | --- |
| Client responses and account metrics | 8 | 182 | 155 | 337 | Account totals |
| Foundry request logs from 15:49 UTC onward | 4 | 100 | 77 | 177 | Signed-in user's object ID |
| Earlier calls missing from request logs | 4 | 82 | 78 | 160 | No independent user match |

The last two rows add up to the first. In `RequestResponse`, all four later `create-response` records had
HTTP 200, a matching service request ID, the expected deployment, the
signed-in user's `callerObjectId` and exact input and output counts.
The [standalone query](attribution.kql) returned the same 4 requests and
177 tokens. The four `AzureOpenAIRequestUsage` rows had no caller field.
Combining the two categories as independent requests would double count.

The initial four calls still had no matching rows more than two hours
later. We could not establish the cause. The full-run reconciliation
correctly reports incomplete coverage. Treat this as a demonstration of
user attribution. Billing would require a separate completeness check.

The metric definitions on this account expose no caller dimension on
`AzureOpenAIRequests`, `ProcessedPromptTokens` or `GeneratedTokens`.
Use the per-request checks below to establish identity.

## Evidence and safeguards

* The [diagnostics template](attribution.bicep) enables only
  `RequestResponse` and `AzureOpenAIRequestUsage`. It uses a dedicated
  workspace with local authentication disabled, workspace permissions,
  30 days of retention and a 0.1 GB daily ingestion threshold. The threshold
  can be exceeded during ingestion and is independent of Azure cost alerts.
  Account-wide diagnostics can include sensitive data. Use an isolated
  test account and synthetic prompts. Verify retention and consent first.
* The [client](attribution.py) checks the current Azure CLI user, tenant,
  token audience and expiry. Foundry makes the authorization decision.
  The client keeps the token out of command-line arguments, output and
  experiment files. Keep the existing Azure CLI authentication cache private.
  The only local evidence is usage metadata and request IDs in a private
  directory outside the repository.
* A deliberate anonymous request should be denied. Then run one authenticated
  request and a three-request batch with distinct input lengths. All use
  `store: false`. A 401 or 403 means no successful inference. Check the
  exact authorization error before changing any access. The
  [Cognitive Services OpenAI User role](https://learn.microsoft.com/en-us/azure/foundry-classic/openai/how-to/role-based-access-control)
  supports Entra inference at account scope.
* [Foundry diagnostic guidance](https://learn.microsoft.com/en-us/azure/foundry/how-to/diagnostic-logging)
  identifies `callerObjectId`, `promptTokens`, and `completionTokens` on
  supported request paths. Caller information can be absent, new logs can
  take up to two hours, and one row need not equal one request. The
  [report](attribution_report.py) compares against the signed-in user
  privately. Count each service ID once. Require a successful response,
  matching caller and deployment, and exact input and output counts.
  Treat missing fields or conflicting records as unresolved. Account
  metrics alone do not establish who made a request.

## Running the checks

Use a dedicated test deployment, approved diagnostics and private VNet
client, and a local owner-only state directory. Review the group and
subscription before provisioning. In the commands below `FOUNDRY` is the
test account name, `FID` its resource ID, `RG` its resource group, `LA` the
workspace name and `TRACKDIR` an absolute path outside the checkout.
The client reads the test bridge's subscription, group, region and random
run label from `$TRACKDIR/bridge.json`. It uses the repository's scoped
[Azure transport](mac_proxy.py) and the [temporary client Bicep](attribution_hop.bicep).
The temporary client exits after 45 minutes. It exposes no inbound port.
The WebSocket closes with each client process. For same-day trials, keep
the container group and use it again only within the approved test scope.
The report needs no connection to the model. The diagnostic setting
stays active until explicitly changed. The workspace retains records
for 30 days.

For this repository's East US 2 test layout, run from this directory on a
trusted Mac with Azure CLI, Python, `certifi` and `websocket-client`.
Check that the current user can invoke the test deployment and query the
workspace. Provision [the diagnostic setting](attribution.bicep) once with
approved `accountName` and `workspaceName` parameters. Verify the private
DNS address against the private endpoint's network interface and set
`ENDPOINT_IP` to that address. The forwarder accepts only this test
network's private endpoint subnet. Use a fresh directory for each trial.

```bash
set -eu
umask 077
export RG FOUNDRY LA TRACKDIR
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export FID="$(az cognitiveservices account show -g "$RG" -n "$FOUNDRY" --query id -o tsv)"
mkdir -m 700 "$TRACKDIR"
subnet="$(az deployment group show -g "$RG" -n acawss-network --query properties.outputs.probeSubnetId.value -o tsv)"
run="$(python3 - <<'BRIDGE'
from pathlib import Path
import json, os, secrets
run = secrets.token_hex(6)
with (Path(os.environ["TRACKDIR"]) / "bridge.json").open("x") as out:
    json.dump(dict(subscription=os.environ["SUBSCRIPTION"], rg=os.environ["RG"],
                   run=run, region="eastus2"), out)
print(run)
BRIDGE
)"
az deployment group create -g "$RG" -n "acawss-pair-$run" \
  --template-file attribution_hop.bicep --mode Incremental \
  --parameters runId="$run" subnetId="$subnet" accountName="$FOUNDRY" endpointIp="$ENDPOINT_IP" \
  --query properties.provisioningState -o tsv
```

Confirm the temporary client is running. Stop on any unexpected result.

```bash
python3 -Bu attribution.py negative
python3 -Bu attribution.py single
# Wait for a match on the first call before measuring a batch.
python3 -Bu attribution_report.py
python3 -Bu attribution.py batch
```

For a new workspace, run the single request first and wait for the report
to confirm a caller match before relying on any batch results. During
ingestion delays, repeat only the report. Once logging is active, an
optional `python3 -Bu attribution.py verify` makes three additional calls
with distinct input lengths. To stop the temporary client early, check
the group name and run tag before running the stop command.

```bash
test "$(az container show -g "$RG" -n "acawss-pair-$run" --query tags.acawssRun -o tsv)" = "$run"
az container stop -g "$RG" -n "acawss-pair-$run"
python3 -Bu attribution_report.py
```

The report uses the UTC times in the local records and exits unsuccessfully
if any completed user call lacks a verified match. To reproduce just
the second window on this dataset, run
`python3 -Bu attribution_report.py --since 2026-12-16T15:49:00+00:00`.
Keep the full-run result alongside the second window so the gap stays
visible. For a separate view, open **Logs** on the dedicated Log Analytics workspace and paste the
[usage query](attribution.kql). Set the time range, resource ID and Entra
user **object ID** in the resource tenant. A blank result is inconclusive.
The query summarizes requests by deployment for that principal during the
selected time window. Concurrent calls from the same principal could also
appear. The report uses service request IDs to isolate this trial.

The offline tests use synthetic IDs and intentionally duplicate rows,
supply mismatched token counts and exercise missing caller fields.
