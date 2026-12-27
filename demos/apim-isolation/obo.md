# Two-developer Foundry delegation lab

This is an operator-run experiment for [delegated inference](../../docs/delegated-inference.md). The extension does not run these scripts. Use only a disposable Azure environment where both users have authorized the test. The baseline needs no editor, private endpoint or Git credential. An optional Copilot CLI turn exercises the same delegated route after the expiry check. The lab shares the [Managed exchange policy](../../infra/enterprise/policies/verify-delegation.inc) and ten-second ACA deadline. Its fixed test grants substitute for production sandbox discovery.

```mermaid
sequenceDiagram
    participant Guest as Sandbox
    participant Proxy as ACA egress
    participant APIM
    participant CM as Credential Manager
    participant Entra
    participant Model as Foundry
    Guest->>Proxy: Responses POST without a developer token
    Proxy->>APIM: Authenticated callback with sandbox ID and destination
    APIM->>CM: Get the enrolled user's platform access token
    CM-->>APIM: Current platform token
    APIM->>APIM: Verify signed user, tenant, client and scope against grant
    APIM->>Entra: Exchange platform token on behalf of that user
    Entra-->>APIM: Delegated Cognitive Services token
    APIM-->>Proxy: Replace Authorization for this one request
    Proxy->>Model: Forward the original POST
    Model-->>Guest: Model output and token counts through ACA
```

The lab uses a dedicated group and a trusted operator who creates two empty sandboxes and pins each ID and owner to one APIM operation. No developer can choose the operation at runtime. The group identity authenticates the ACA callback and has no Foundry role. APIM's managed identity can read both connections and write timing evidence. Restrict policy editing, tracing, group administration and storage access to trusted operators. The [webhook](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress/webhook) gives ACA access to a bearer token outside the guest. The model body stays off APIM.

## Before starting

- Use the public Azure cloud, East US 2 for the sandbox lab, a current Azure CLI with Bicep, Node 24, Bash and jq. Install the repository dependencies with `bash scripts/install.sh`. Run from the repository root. The group must support ACA Sandboxes and APIM Consumption. Have an existing, approved, keyless Foundry account with the `gpt-5-nano` deployment and a public Responses endpoint. Use an isolated model account. Other clients with the user's permissions can call that account directly.
- The signed-in operator doubles as developer A. Developer B needs a different, tenant-local user account. The operator needs Azure permissions for lab resources, scoped role administration and diagnostics on the model account, plus Entra permissions for app registrations, service principals and specific personal consent grants. The Cognitive Services enterprise application must exist. Keep both users' object IDs private.
- This creates billable resources and two three-hour sandboxes. The diagnostics export covers **all** RequestResponse records on that account during the test. The report selects only the two users. The OAuth permission `user_impersonation` can exercise the user's existing Cognitive Services access. Obtain approval for both personal grants. There is no tenant-wide consent or token lifetime change. Allow time for normal token expiry and diagnostic ingestion. Clean up even after a failure.

## Prepare a disposable gateway

Fill in the placeholders. The exact subscription, tenant, users and random suffix must stay the same through cleanup. Save the nonsecret variables and the restricted `tests/results/obo-$run` journal for recovery.

```bash
set -eu
umask 077
export sub='<subscription-guid>' tenant='<tenant-guid>'
export alpha='<operator-object-id>' beta='<second-user-object-id>'
export modelsrg='<model-resource-group>' account='<foundry-account-name>'
export run="$(node -p "require('node:crypto').randomBytes(6).toString('hex')")"
lab=demos/apim-isolation
rg=rg-ahp-pilot-$run
d=tests/results/obo-$run
test "$(az account show --subscription "$sub" --query tenantId -o tsv)" = "$tenant"
test "$(az group exists --subscription "$sub" -n "$rg")" = false
mkdir -p tests/results
mkdir "$d"
az group create --subscription "$sub" -l eastus2 -n "$rg" --tags remoteAhpPilot="$run" -o none
az deployment group create --subscription "$sub" -g "$rg" -f "$lab/obo-lab.bicep" \
  -p run="$run" operatorObjectId="$alpha" publisherEmail='<operator-email>' \
  --query properties.outputs -o json > "$d/outputs.json"
jq '{id:.webhookIdentityId.value,clientId:.webhookClientId.value,principalId:.webhookPrincipalId.value}' "$d/outputs.json" > "$d/mi.json"
jq -er '.workspaceCustomerId.value' "$d/outputs.json" > "$d/customer"
bash "$lab/obo-access.sh" create
```

[The access script](obo-access.sh) creates a temporary custom role with only `Microsoft.CognitiveServices/accounts/OpenAI/responses/write`. It assigns the role directly to each user at the existing account, and exports diagnostics to the new workspace. If propagation is slow, check `bash "$lab/obo-access.sh" verify` before continuing.

## Enroll both accounts

[The enrollment helper](obo-enroll.mts) creates three single-tenant registrations. The browser client requests `Inference.Use` on the platform API. That API requests Cognitive Services on behalf of the user. The third registration identifies the webhook and exposes a separate status check restricted to the operator via Azure CLI. Enrollment writes two five-hour client secrets directly to the new APIM provider and secret named value. Use a managed vault and rotation in a durable deployment.

```bash
node "$lab/obo-enroll.mts" apps
node "$lab/obo-enroll.mts" grants
node "$lab/obo-enroll.mts" provider
node "$lab/obo-login.mts" alpha
node "$lab/obo-login.mts" beta
```

Each login pauses for a one-use loopback link. Use separate browser profiles on the operator's computer. Sign in only on Microsoft, confirm the expected gateway name and wait for the connected message. The browser callback alone cannot prove whose identity was used. The next check verifies the signed claims.

## Exercise the two sandboxes

```bash
pilot() { node "$lab/obo-run.mts" "$@"; }
for who in alpha beta; do
  pilot create "$who"
  pilot infer "$who" none closed
  pilot configure "$who"
  pilot probe "$who" own
  pilot bind "$who" own
  pilot infer "$who" own baseline
done
for who in alpha beta; do
  pilot probe "$who" swap
  pilot bind "$who" cross
  pilot infer "$who" cross wrong-sandbox
  pilot bind "$who" swap
  pilot infer "$who" swap wrong-connection
  pilot bind "$who" own
done
```

The fixed guest probe runs as an unprivileged user, requests `PONG` without tools or response storage, and returns only status, identifiers and usage. An own-route call requires HTTP 200 and the exact answer. The other three cases require HTTP 403. A crossed route tests the sandbox ID check. A swapped connection keeps the correct sandbox ID but selects the other user's valid grant. The operator check must stop at `owner`. Never install deliberate swaps in a shared deployment.

## Wait for real expiry

```bash
node "$lab/obo-evidence.mts" wait
for who in alpha beta; do
  pilot probe "$who" own preflight && pilot infer "$who" own renewed
done
node "$lab/obo-evidence.mts" timing
node "$lab/obo-evidence.mts" usage
```

For the interactive path, the operator probe checks the connection and performs the exchange before submitting a fresh model request. The deployed extension uses the authenticated Foundry status operation for this step. Time the check and record any retry separately. For a cold control, omit the probe and record the very first guest response. Never describe a recovery as a first-attempt success. A denied request does not prove a token was invalid, and a timed-out model request may have incurred usage. Keep the operator available to initiate the next test. Closing the browser is fine. [The evidence reader](obo-evidence.mts) waits past the latest original platform `exp` and APIM exchange time plus `expires_in`, using Azure's clock. The policy records the signed platform token's issue and expiry times and Entra's lifetime fields. It never decodes or stores the downstream token. Access tokens, refresh tokens and prompts are absent from these records. Storage is a test instrument. A failed evidence write denies the request. The [timing check](obo-timing.mts) requires a later assertion for each user. A hook record by itself cannot establish inference success.

[The usage check](obo-report.mts) requires an exact one-to-one match between a response identifier and Foundry `CorrelationId`, the expected `callerObjectId`, deployment and both token counts. The search allows five minutes of workstation clock drift. A time-only match never counts. Exit 2 means evidence is missing or inconsistent. Retry after ingestion and investigate any unresolved difference. Count even an HTTP 200 response that ran out of output tokens.

## Optional Copilot CLI check

Use the same approved, empty alpha guest with its own route restored. Run from the checkout after building the packages. Staging uploads the two pinned Microsoft archives. It verifies their SHA-256 digests on both ends and runs the image installer offline. You can stage during the wait. Run the prompt only after collecting expiry evidence.

```bash
mkdir -p "$d/archives"
commit=$(sed -n 's/^commit=//p' packages/aca-provisioning/assets/stage-host.sh)
for part in cli-linux-x64 server-linux-x64; do
  curl -qfsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 300 "https://update.code.visualstudio.com/commit:$commit/$part/stable" -o "$d/archives/$part.tgz"
done
node "$lab/obo-copilot.mts" alpha stage "$d/archives"
pilot probe alpha own preflight && node "$lab/obo-copilot.mts" alpha prompt
```

The [single-use probe](obo-copilot.mts) starts Agent Host on guest loopback, registers the model using the bridge code and requests a fixed reply with no tools. One turn can generate multiple billable requests. If polling is interrupted, use `node "$lab/obo-copilot.mts" alpha status`. Never rerun the prompt to recover a lost result. The baseline usage check correlates only direct Responses probes. Use the [delegated report](../../docs/delegated-usage.md) for account totals. The guest check does not exercise either VS Code UI.

## Revoke and check the other user

```bash
pilot revoke alpha
pilot probe alpha own revoked
pilot infer alpha own revoked
pilot infer beta own control
pilot disconnect beta
pilot infer beta own revoked
pilot revoke beta
node "$lab/obo-evidence.mts" usage
```

Revocation replaces the fixed APIM operation with a deny policy. Wait for propagation before the guest probe. Disconnect removes the personal Credential Manager connection. Check this independently of policy revocation. Neither action promises immediate Entra token invalidation. If a call succeeds unexpectedly, close its route and investigate. For an emergency stop, disable guest egress first.

## Clean up

Use the same variables and journal. Run the applicable steps individually after an interrupted setup. Keep the journal if any check fails. Never remove a pre-existing group, model account, role or export.

```bash
for who in alpha beta; do
  pilot deny "$who"
  pilot remove "$who"
  pilot disconnect "$who"
done
bash "$lab/obo-access.sh" cleanup
bash "$lab/obo-access.sh" gone
node "$lab/obo-enroll.mts" cleanup
node "$lab/obo-enroll.mts" gone
node --input-type=module -e 'import {aca} from "./demos/apim-isolation/lab.mts"; const s=await aca("sandboxes"); if(s.value.length || s.nextLink) throw Error("Check sandbox inventory")'
test "$(az group show --subscription "$sub" -n "$rg" --query tags.remoteAhpPilot -o tsv)" = "$run"
az resource list --subscription "$sub" -g "$rg" --query '[].{name:name,kind:type,tag:tags.remoteAhpPilot}' -o table
```

Only after confirming the expected gateway, group, proxy identity, storage account and workspace belong to this run, remove the disposable group. This removes the remaining APIM policies, secret named value and provider. Check normal Azure deletion, without purging recoverable resources.

```bash
az group delete --subscription "$sub" -n "$rg" --yes
az group exists --subscription "$sub" -n "$rg"
```
