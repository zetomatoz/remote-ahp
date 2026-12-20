# Experiment B · Private sandbox inference with an Entra user

[Experiment A](ATTRIBUTION.md) tested direct requests from a Mac. Here
the Mac signed in and orchestrated the test. The **sandbox** opened the
model connection, built the requests and read the responses. The test
used a Python probe on an isolated Ubuntu disk. It did not launch VS Code,
a Dev Container or a Copilot session.

```mermaid
flowchart LR
    mac["Mac · signed-in user"] -->|"Obtain delegated access token"| entra["Microsoft Entra"]
    mac -->|"Temporary token via ACA management"| secret["Sandbox group secret"]
    mac -.->|"Start probe with ACA exec"| sb["Dedicated ACA sandbox<br/>No ports or application credentials"]
    sb -->|"HTTPS POST without authorization"| proxy["ACA egress proxy<br/>Inspect TLS and set Authorization"]
    secret -->|"Resolve at the proxy"| proxy
    proxy -->|"Private Link"| foundry["Private Foundry<br/>GPT-5 nano"]
    foundry -->|"RequestResponse"| logs["Log Analytics<br/>Caller ID and token counters"]
```

The control path used public Azure authentication and management endpoints.
There was no Mac inference request, temporary ACI relay or public Foundry
access. We verified the services hostname against its private endpoint NIC,
required DNS and the sandbox socket peer to match it, and checked ACA egress
decisions. Full TLS inspection allows the ACA proxy to see request data.
Only synthetic prompts were used with `store: false`.

The [subsequent Mac Agents trial](AGENTS_USER.md) tested the same approach
with remote Copilot and a fresh sandbox.

## Live results · December 16, 2026

| Service time (UTC) | Egress policy | HTTP | Input | Output | Total |
| --- | --- | ---: | ---: | ---: | ---: |
| 17:52:29 | Deliberately invalid bearer | 401 | — | — | — |
| 17:53:13 | No authorization | 401 | — | — | — |
| 17:53:24 | Entra user | 200 | 14 | 19 | 33 |
| 17:53:26 | Entra user | 200 | 25 | 19 | 44 |
| 17:53:30 | Entra user | 200 | 46 | 19 | 65 |
| 17:53:39 | Temporary token and transform removed | 401 | — | — | — |
| | **Completed requests** | **3** | **85** | **57** | **142** |

The table includes the invalid-token control and the measured run.
Including setup and retries, ACA recorded ten HTTPS POSTs to the exact
Foundry path and no other allowed destinations. Six anonymous requests
and one deliberately invalid request returned HTTP 401. The three
successful requests each had a separate egress decision within two
seconds of its response timestamp. The audit uses time proximity only as
supporting evidence. Foundry correlation relies on exact service IDs.

### Foundry attribution

The service returned a unique `apim-request-id` with each response.
`AzureOpenAIRequestUsage` contained all three matching correlation IDs
and all three token pairs. Its records contain no caller object ID.
The account-level token metrics also reported 85 input and 57 output.

After more than 15 minutes, `RequestResponse` contained two of the three
IDs. Both matched the signed-in user's Entra object ID and neither matched
the existing sandbox managed identity. The [per-user KQL](attribution.kql)
reported 39 input and 38 output tokens (77 total). The 65-token response
had no matching caller record at that check. The account request metric
also showed only two. A second lookup over a four-hour window found no
additional matches. The report correctly marked the run incomplete.
These results establish that delegated attribution works on this path.
They leave a gap for per-user accounting. We did not determine whether
the record was delayed or missing permanently. Recheck the saved IDs
before treating the numbers as final. Keep the application receipts for
reconciliation and separate outstanding calls from user-verified totals.

## Security boundaries

* This is keyless **delegated bearer injection**. The Mac used an existing
  interactive Azure CLI session to request a Cognitive Services access
  token. The controller checks the expected user, tenant, audience and
  remaining lifetime before sending it through stdin to the ACA CLI.
  No API key, refresh token or Azure CLI profile was given to sandbox code.
  The test did not implement the [OAuth on-behalf-of exchange](https://learn.microsoft.com/en-us/entra/identity-platform/msal-authentication-flows#on-behalf-of-obo)
  or refresh a token for a long-running agent.
* [Sandbox group secrets](https://sandboxes.azure.com/docs/sandboxes/secrets)
  are shared at group scope. Anyone with appropriate secret or policy
  permissions could retrieve or reuse the token. A bearer token's own
  authority can extend beyond this deployment. Deleting the bundle
  removes this copy and does not revoke copies made elsewhere.
* The [egress transform](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress)
  removes `api-key` and sets the bearer only for POST to the exact account
  host and `/openai/v1/responses`. Any process in the sandbox can use that
  route while enabled. The route limits neither the request body nor the
  deployment selected there. Use a trusted, isolated test group. This
  pattern needs a separate review before use with multiple users.
* The first dummy run exposed an ACA CLI metadata difference. Secret
  bundles use `id` in list results. We recovered the dummy bundle, fixed the
  check and proved cleanup before using the real user token. The final
  check found zero group secrets, no pending marker, no ingress ports and
  no egress rules, with default action Deny. The sandbox and private
  resources were retained with their lifecycle settings.

## Reproduce in the dedicated test environment

Use the private test account, VNet connection, user role and diagnostic
workspace from [the setup](ATTRIBUTION.md). Confirm logging works first.
Run from this directory in a trusted shell with `az`, `aca` and the
project's Python dependencies. Set `RG`, `FOUNDRY`, `LA` and an unused
absolute `TRACKDIR` outside the repository. Keep the role and the CLI
session scoped to the intended tenant. The existing template suspends
after 15 minutes of inactivity and requests automatic deletion after
24 hours. Review both settings before provisioning.

```bash
set -eu
umask 077
export RG FOUNDRY LA TRACKDIR
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export FID="$(az cognitiveservices account show -g "$RG" -n "$FOUNDRY" --query id -o tsv)"
export SG="$(az deployment group show -g "$RG" -n acawss-network --query properties.outputs.sandboxGroup.value -o tsv)"
export ACA_SUBSCRIPTION="$SUBSCRIPTION" ACA_RESOURCE_GROUP="$RG" ACA_REGION=eastus2 ACA_SANDBOX_GROUP="$SG"
mkdir -m 700 "$TRACKDIR"
label="user-$(openssl rand -hex 8)"
printf '%s' "$label" > "$TRACKDIR/label"
cat sandbox.yaml > "$TRACKDIR/sandbox.yaml"
cat >> "$TRACKDIR/sandbox.yaml" <<YAML
  trafficInspection: Full
customerVnetConnectionName: "$FOUNDRY"
labels:
  trial: "$label"
YAML
aca sandbox validate --file "$TRACKDIR/sandbox.yaml"
aca sandbox apply --file "$TRACKDIR/sandbox.yaml"
aca sandbox list --selector "trial=$label" -o json |
  python3 -c 'import json,sys; (item,)=json.load(sys.stdin); print(item["id"])' > "$TRACKDIR/sid"
python3 -Bu sandbox_user.py invalid
```

The controller requires a dedicated sandbox with no other volumes,
connections, credentials or ingress ports. Confirm the group is trusted
and temporary **user token storage at group scope** is authorized. The
next command makes three billable calls. Run one controller at a time.

```bash
python3 -Bu sandbox_user.py user --allow-temporary-group-token
python3 -Bu sandbox_user.py audit
python3 -Bu attribution_report.py
```

Repeat only the report if diagnostics are still arriving. For a separate
cross-check, run [the KQL query](attribution.kql) with the correct resource,
user object ID and test window. Exclude any overlapping user activity.
The report reconciles by service IDs. A session ID or user name in a prompt
would not establish who authorized the operation.

If interrupted, check the private `pending-bundle` marker. With the same
sandbox running, use `python3 -Bu sandbox_user.py recover` to remove the
temporary injection and restore deny-all. If the sandbox is unavailable,
an authorized administrator must remove the exact marked group secret
and verify its absence. Confirm deny-all before reopening the sandbox.
Never print a secret to troubleshoot a failed request.
