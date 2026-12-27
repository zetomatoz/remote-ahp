# Git with a Credential Manager webhook

This operator lab uses an isolated Git Smart HTTP server in a second Azure Container Apps (ACA) sandbox group. Its repository and Entra audience exist only for the experiment. This lab informed [Managed Mode](../../docs/enterprise.md). Direct Mode uses the separate [workstation relay](../../packages/aca-provisioning/src/azureRepos.ts).

## Observed in DEV on 24 December 2026

**Both pull and push succeeded after the first developer token expired.** One personal consent covered the entire run. Microsoft Graph reported a single user grant for the test API's `Git.Access` permission. The credential provider used the built-in Entra authorization-code flow. No Azure DevOps repository or credential was involved.

| Check | Observation |
| --- | --- |
| Initial access | Git cloned `2cfc7b9b3803`. A second sandbox in the same group could not read. A push under the read grant failed. |
| Idle interval | The server advanced main to `58a092f710c5`. No Git activity occurred while the first credential expired. The server checked again 10 seconds past the signed expiry. |
| Pull | At expiry +15 seconds, `git pull --ff-only` reached the advanced commit. The server verified a different signed bearer for the same tenant, developer, client, audience and permission. |
| Push | At expiry +42 seconds, the server accepted `e08ff959c586` on `ahp-pilot` after the operator enabled writes. The client and server agreed on that commit. Main stayed at `58a092f710c5`. |
| Revocation | The next read failed while the replacement token was still valid. Supplying genuine destination and sandbox metadata without the managed identity also returned a denial. |
| Secret stores | The developer run used managed identity for the webhook. Both groups reported zero secrets under the read grant and after revocation. The client had no stored Git credential or credential-bearing remote URL. |
| Cleanup | Verified both groups had zero guests and secrets, and APIM had zero active credential providers. Removed the resource group, the three application registrations and service principals, and the fixture lifetime policy. |

Times above use the Git server's clock and the original JWT `exp` claim. We applied a ten-minute lifetime policy to the fixture service principal only. We used the actual expiry for the test because the issue timestamp can be backdated. The operator triggered each step through ACA. No second developer sign-in or manual token replacement occurred.

**What proves renewal?** The Entra run proves the server received a replacement credential after expiry. It cannot count Entra's internal token exchanges. A separate synthetic authorization server recorded one authorization-code exchange and one refresh grant. In that run, pull and push also succeeded after expiry. The extra post-push read replaced the last upload timestamp, so we added the separate pull snapshot for the Entra run.

## Where the bytes go

```mermaid
sequenceDiagram
    participant Git as Sandbox Git
    participant Proxy as ACA proxy
    participant APIM as APIM Consumption
    participant CM as Credential Manager
    participant ID as Entra
    participant Repo as Git fixture
    Git->>Proxy: Git HTTPS request
    Proxy->>APIM: Managed identity + group, sandbox, method, host and path
    APIM->>APIM: Check caller, fixed grant and deadline
    APIM->>CM: Get the developer's connection
    opt Expired or near expiry
        CM->>ID: Refresh the delegated grant
        ID-->>CM: New credentials
    end
    CM-->>APIM: Current access token
    APIM-->>Proxy: Set one header for this request, cache lifetime zero
    Proxy->>Repo: Git HTTPS request with injected bearer and Git body
    Repo-->>Proxy: Git result and pack data
    Proxy-->>Git: Git response
```

1. **The developer consents once.** Azure CLI manages the experiment. A separate browser login authorizes APIM for the fixture's delegated `Git.Access` permission. Credential Manager stores the renewable connection. The APIM system identity is its only configured reader.
2. **Git connects to the fixture.** A full-inspection [ACA egress webhook](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress/webhook) pauses only matching Git requests. A separate group identity signs the webhook call. Every guest must have that identity disabled. The hook requests no Git headers, body or query string.
3. **APIM checks the grant.** One pinned sandbox can read a single repository before an absolute deadline. An operator can open writes. The caller cannot choose a connection, sandbox assignment or destination. A peer in the same group has the same route and no grant. The fixed binding replaces the registration database for this experiment.
4. **Credential Manager supplies the access token.** [Renewal happens on demand](https://learn.microsoft.com/en-us/azure/api-management/credentials-overview#when-are-the-access-tokens-refreshed). APIM returns a literal header mutation to the trusted ACA proxy. ACA receives that short-lived value in memory. It needs no developer secret in its group store. The proxy sends the request directly to the test server. The lab uses `x-pilot-git` for the fixture to keep its application credential separate from ACA ingress. Azure Repos would need `Authorization`.
5. **The server checks the developer.** It verifies the Entra signature, tenant, issuer, test audience, client, developer object ID, delegated scope and lifetime. It records timestamps, counters and whether a bearer changed. Git runs without credential helpers. The Git backend gets the request body and an allowlisted CGI environment. The server restricts writes to one creation of `refs/heads/ahp-pilot`.

**Cost.** This uses [APIM Consumption](https://azure.microsoft.com/en-us/pricing/details/api-management/) with no provisioned gateway units. Microsoft lists the first million operations per subscription as included. Check the subscription's aggregate usage and agreement. With `cacheTtlSeconds: 0`, each matched Git HTTP request calls the gateway, so one pull can cost several operations. Removing Git bytes from APIM reduces payload and forwarding work. It does not eliminate request fees or the extra round trip. A positive TTL would cache a token-bearing decision at ACA and delay revocation. Keep it zero here. The public endpoints in this lab do not establish compatibility or pricing for private networking.

## Reproduce in an isolated subscription

Use Node 24, Bash, Azure CLI and a trusted operator with rights to create tagged resource groups, sandbox groups, role assignments, a managed identity, APIM Consumption, single-tenant registrations and their service principals. The optional short lifetime needs additional Graph permissions. Use an empty foundation per run. Keep the suffix for recovery. Each guest has a three-hour deletion limit. APIM and directory resources need explicit cleanup.

```bash
set -eu
umask 077
az account show --query '{name:name,subscription:id,tenant:tenantId}'
export sub=$(az account show --query id -o tsv)
export run=$(openssl rand -hex 6)
lab=demos/apim-isolation
rg=rg-ahp-pilot-$run
sg=ahpsg$run
apim=ahpgw$run
operator=$(az ad signed-in-user show --query id -o tsv)
scope=/subscriptions/$sub/resourceGroups/$rg/providers/Microsoft.App/sandboxGroups/$sg
role=c24cf47c-5077-412d-a19c-45202126392c
test "$(az group exists -n "$rg")" = false
az group create -n "$rg" -l eastus2 --tags remoteAhpPilot="$run" -o none
mi=$(az identity create -g "$rg" -n "hook-$run" --tags remoteAhpPilot="$run" --query id -o tsv)
az rest -m put -u "https://management.azure.com$scope?api-version=2026-07-01" \
  --body "{\"location\":\"eastus2\",\"tags\":{\"remoteAhpPilot\":\"$run\"},\"identity\":{\"type\":\"UserAssigned\",\"userAssignedIdentities\":{\"$mi\":{}}},\"properties\":{}}" -o none
az rest -m put -u "https://management.azure.com${scope}git?api-version=2026-07-01" \
  --body "{\"location\":\"eastus2\",\"tags\":{\"remoteAhpPilot\":\"$run\"},\"properties\":{}}" -o none
for group in "$scope" "${scope}git"; do
  az role assignment create --assignee-object-id "$operator" --assignee-principal-type User --scope "$group" --role "$role" -o none
done
az apim create -g "$rg" -n "$apim" -l eastus2 --sku-name Consumption --sku-capacity 0 \
  --publisher-name 'Remote AHP DEV pilot' --publisher-email "$(az account show --query user.name -o tsv)" \
  --enable-managed-identity --tags remoteAhpPilot="$run" -o none
```

### Run with an Entra developer

Only the test resource's service principal gets the optional [lifetime policy](https://learn.microsoft.com/en-us/entra/identity-platform/configurable-token-lifetimes). Omit `--short` for normal expiry. The client password goes from Graph to APIM over HTTPS through operator process memory. The Entra setup writes nonsecret recovery IDs to `tests/results/hook-entra-<run>.json`.

```bash
node "$lab/hook-entra.mts" create "$operator" --short
node "$lab/hook-connect.mts" setup "$operator"
node "$lab/hook-connect.mts" login "$operator"
```

Open the one-use loopback link on the operator workstation within two minutes. Check the account, client and fixture names. Consent only for yourself. If APIM still shows an unauthenticated connection, confirm the single-use APIM code from the final Azure portal redirect on this same connection. Do not copy an access token, Microsoft login code or the whole URL.

```bash
node "$lab/hook-gateway.mts" status "$operator"
# Only if required, in Bash
read -rs -p 'APIM confirmation code: ' code
printf '%s' "$code" | node "$lab/hook-connect.mts" confirm "$operator"
unset code
```

Once connected, run `bash demos/apim-isolation/hook-run.sh entra`. The operator launches Git commands through ACA. No desktop process handles Git packets or token renewal. During the idle interval the script checks only the fixture's local state. Revoked consent, an interaction challenge, missing sandbox metadata or a webhook timeout should interrupt Git. The hook fails closed.

### Run with a synthetic issuer

On a fresh disposable foundation, skip the Entra setup and run `bash demos/apim-isolation/hook-run.sh synthetic`. This is a real Credential Manager authorization-code connection with a test identity and a five-minute test token. A one-time synthetic consent and a separate client secret stay out of command arguments. The server stores one-way verifiers. The issuer counts code exchanges and refreshes. In this variant only, the ACA client group holds a random API-scoped APIM subscription key for webhook authentication. This key cannot sign in to Git. Anyone who can read the proxy key can impersonate the hook, so use this variant only with synthetic credentials.

### Check and clean up

The runner writes results to `tests/results/hook-proof-<run>/`. [The evidence checker](hook-evidence.mts) compares the server before expiry, after expiry, immediately after pull and after push against the client commits. The push also runs `ls-remote`, which can produce a later read. The separate pull snapshot prevents that read from substituting for the pull.

Always clean up a partial run. Inspect the tagged groups and nonsecret recovery records first. Stop if the account or ownership differs. Run these commands for the resources that exist. After an interruption, close both client policies before removing a referenced proxy key. Reconcile any partial guest from its role and run labels. The application cleanup works independently of the resource group.

```bash
test "$(az account show --query id -o tsv)" = "$sub"
test "$(az group show -g "$rg" --query tags.remoteAhpPilot -o tsv)" = "$run"
dir=tests/results/hook-proof-$run
get_field() { node -p "require('./$dir/$1.json').$2"; }
owner=$(get_field fixture developerOid)
if test "$owner" = undefined; then owner=$(get_field fixture owner); fi
node "$lab/hook-gateway.mts" remove "$owner"
for role in client peer; do
  node "$lab/hook-aca.mts" delete "$(get_field "$role" id)" "$mi"
done
node "$lab/hook-fixture.mts" delete "$(get_field fixture id)" "$owner"
if test -f "tests/results/hook-entra-$run.json"; then
  node "$lab/hook-entra.mts" cleanup "$operator"
else
  node "$lab/hook-proof.mts" remove
fi
az group delete -g "$rg" --yes
test "$(az group exists -n "$rg")" = false
```

## Limits for production

A trusted Git endpoint necessarily sees the presented access token. Here the server runs in a separate disposable ACA guest with no managed identity, no egress and public TLS ingress to the application verifier. Neither the server nor the proxy should log credentials. Empty secret inventories and policy inspection do not prove the absence of every transient copy in provider diagnostics. Do not enable request tracing on this route.

A compromised process in an authorized guest can use the entire open grant. The webhook cannot enforce a particular commit or branch from Git's binary request body. The server must enforce branch policy. A platform administrator can change the gateway or the group. This test uses one developer and one denied peer, with a trusted operator controlling both. A production rollout still needs [protected registration and isolation](../../docs/git-access-design.md#isolation-in-a-shared-sandbox-group), account binding, consent recovery and an approved real Azure Repos integration test.
