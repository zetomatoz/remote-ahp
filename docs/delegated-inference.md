# Delegated Foundry inference in Managed Mode

**Available in 0.13.0 and later.** The [platform setup guide](managed-foundry.md#delegated-user-access) covers both VS Code editions. Use this option when developers can call Foundry as themselves. Each person authorizes a separate connection for model inference. The platform needs one identity for the ACA proxy and two shared applications for delegation, with no per-developer managed identity. No Remote AHP cloud service is required.

The [two-developer lab](../demos/apim-isolation/obo.md) tests the same [token exchange policy](../infra/enterprise/policies/verify-delegation.inc) in isolated sandbox routes. The Managed gateway also reads the live sandbox, checks its owner, image, identity settings and egress policy, and provisions the repository. The lab and packaged editor tests cover different parts of that flow.

**The decision for the platform team** is whether developers may call Foundry under their own identities. Delegation requires that permission. Anyone with an authorized client and network route could also use it outside Remote AHP. For sandbox-only access, first isolate a dedicated model account behind [network restrictions](https://learn.microsoft.com/en-us/azure/ai-services/cognitive-services-virtual-networks) and test the permitted route. If the organization won't grant developers model access, keep inference under a workload identity and measure usage at a trusted AI gateway.

## What happens when tokens expire?

1. A request reaches the ACA egress proxy. It asks APIM for a decision on this request. A previous allow decision cannot be reused.
2. [Credential Manager](https://learn.microsoft.com/en-us/azure/api-management/credentials-overview) uses the developer’s personal OAuth connection to obtain a current token for the platform API. APIM verifies the signed identity against the sandbox owner.
3. APIM asks Entra for a fresh Foundry token on behalf of that developer. The proxy removes the API key and replaces the authorization header. The guest receives only the model response.
4. If Microsoft requires interaction, open **Connect Managed Foundry...** in the Sandboxes picker with the same account. Signing back in to Git or re-entering the host key cannot repair model consent.

**Why the first prompt could fail.** The old five-second [ACA webhook](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress/webhook) deadline included the entire decision. In DEV, a controlled seven-second delay returned HTTP 403 after 5.02 seconds with that budget. At ten seconds the same test returned HTTP 200 after 7.56 seconds. ACA rejected 15 and 20 seconds. This reproduced the timeout symptom without using any developer credentials. It does not identify which upstream step was slow in the original run.

The delegated callback now allows ten seconds. The live sandbox lookup has a three-second timeout. Each on-behalf-of exchange gets two seconds. APIM retries that exchange once after one second only on a transport failure or server error, and only if less than six seconds have elapsed. A wrong user, a consent error, throttling or an invalid token never triggers that retry. The gateway never replays a model POST. A late or failed callback still denies the request. The Git webhook retains its own five-second limit.

## Checking credentials before a turn

For a delegated Managed workspace, VS Code checks the approved platform profile and personal Foundry connection before forwarding a new interactive chat turn. The authenticated status check lets Credential Manager renew the platform token and lets APIM verify the owner and perform a test exchange outside the short ACA callback deadline. The status response contains no model credential. The real Responses POST still has to pass the independent egress checks. Direct Mode, Git-only workspaces and managed identities skip this step.

The editor uses read-only requests to verify the profile and model connection. It can retry one transient GET across the two checks. Each attempt gets 30 seconds. Rejected permissions and an owner mismatch stop the turn. It never replays a model POST. If validation fails the pending prompt is withheld. Use **Connect Managed Foundry...** for a stale connection and reconnect. Reconnecting by itself needs no new model consent, Git grant or host key entry.

This adds gateway calls before a developer turn. The workstation sends no model token to the sandbox. An autonomous agent already running in the guest can make further requests without the workstation. Such requests bypass the editor check and can still time out when credentials expire mid-task.

## Two-developer expiry retest

In a disposable DEV group, each developer received the expected answer on an authorized baseline call. Each guest got HTTP 403 with a closed route, the wrong sandbox ID or the other developer's connection. All four successful baseline and recovery calls matched the developer ID, deployment, correlation ID and token counts in Azure Monitor.

| Experiment | Observed result |
| --- | --- |
| Ten-second deadline alone | After the first expiry both initial requests received 403 after about 10.2 seconds. A separate credential check for A succeeded. New requests succeeded for both users, with new issue times and no sign-in. |
| Keep the route busy | Two unprivileged HEAD checks every four minutes reached APIM without accessing Credential Manager. Both first POSTs after the next expiry still failed after about 10.2 seconds. The periodic checks were removed. |
| Check the credential before a turn | A's authenticated check passed. B's exceeded the lab's original 18-second client timeout and a second check passed. Both then completed one real, tool-free Copilot CLI turn on `gpt-5-nano` without another sign-in. |
| Revoke access | Denying A's grant blocked A while B received the expected answer. Deleting B's Credential Manager connection then blocked B with its guest rule still open. |

The failed calls produced no completed exchange records. The tests show that transport activity alone was insufficient and a verified credential check worked. They cannot isolate a single slow dependency. The lab used Agent Host on loopback inside the sandbox and a separate operator check. The editor integration is tested separately in the two packaged VSIXs.

### What Azure Monitor counted in the retest

The [delegated usage query](delegated-usage.md) reported seven successful requests on the test deployment, with no missing or conflicting caller IDs. The five direct Responses checks matched by correlation ID, caller and token counts. The two additional records coincided with the successful Copilot turns. The CLI check verified a unique reply. It did not expose a request ID. These are totals for the two identities in the test window.

| Developer | Requests | Input | Output | Total tokens |
| --- | ---: | ---: | ---: | ---: |
| A | 3 | 14,800 | 236 | 15,036 |
| B | 4 | 14,812 | 179 | 14,991 |
| **Total** | **7** | **29,612** | **415** | **30,027** |

The retest used public endpoints and temporary user permissions scoped to Responses write on one model account. No model token was placed in the ACA secret store.

## Original DEV results on 27 December 2026

Two real Entra users enrolled separate APIM Credential Manager connections. A trusted operator started two `azure-dev` sandboxes in one group and pinned the group, sandbox ID, developer and model endpoint in a separate grant for each. Both called `gpt-5-nano` through the public Responses endpoint. The proxy had one shared identity for contacting APIM. Neither guest could use that identity to request tokens.

| Check | Observed result |
| --- | --- |
| Default deny | Both sandboxes received HTTP 403 before the model route opened. |
| Correct owner | Both received the expected `PONG` from the model. |
| Wrong sandbox | Each sandbox received 403 when the operator pointed it at the other user's route. |
| Wrong person | Both directions returned 403 with the correct sandbox ID and the other user's credential connection. The operator check rejected the owner mismatch before exchange, including after renewal. |
| Natural expiry | Both returned `PONG` again without a second sign-in. Each required retries. |
| Revoke one grant | The first sandbox received 403 while the second still received `PONG`. |
| Disconnect one credential | Removing the second user's connection blocked the next request with 403 even though its guest rule remained open. |

**Renewal worked, but the first request was unreliable.** Each sandbox's first two attempts after expiry returned 403 after about 5.2 seconds. No successful exchange record was written for those attempts. That is consistent with the five-second callback timeout. We could not establish which step stalled. A status probe for A succeeded, then both guests succeeded on their third attempt with no policy change or interactive sign-in. Before rollout, measure cold starts, refresh, exchange and the lab-only evidence write separately. Do not automatically replay a model POST on an ambiguous failure.

| User | Original platform expiry (UTC) | Original model token deadline (UTC) | First successful exchange after expiry (UTC) | New platform expiry (UTC) |
| --- | --- | --- | --- | --- |
| A | 07:07:59 | 07:07:57 | 07:21:19 | 08:30:32 |
| B | 07:18:46 | 07:18:44 | 07:21:18 | 08:45:47 |

The platform expiry comes from the signed token. The model deadline uses the gateway's exchange time plus Entra's `expires_in`. Only timestamps and lifetimes were recorded. Both post-expiry exchanges used newly issued platform tokens. These tests establish sandbox route revocation. They do not invalidate tokens already issued by Entra or block a separately authorized client outside ACA.

### Can we report tokens by developer?

**Yes, for all six requests that reached Foundry in this run.** Foundry recorded the developer's Entra object ID in `properties_s.callerObjectId`. We matched the `apim-request-id` header on each model response to the diagnostic `CorrelationId` and verified the deployment, user and input and output counts. Both accounts ran the same model. No user name supplied by the guest was needed.

| Developer | Model requests | Input | Output | Total tokens |
| --- | ---: | ---: | ---: | ---: |
| A | 3 | 42 | 296 | 338 |
| B | 3 | 42 | 60 | 102 |
| **Total** | **6** | **84** | **356** | **440** |

A's first request hit the 256-output-token cap without returning the requested answer. The remaining five responses used minimal reasoning and each returned `PONG` with 14 input and 20 output tokens. The [report](../demos/apim-isolation/obo-report.mts) counts the capped call because it consumed tokens. Allow several minutes for logs to arrive. Grouping by user alone can also include that person's activity outside Remote AHP. Use request IDs or a dedicated account to distinguish the sandbox workload.

## Using the extension

1. Sign into Remote AHP with Azure CLI or VS Code as usual. Review the repository, model account, deployment and how long the sandbox may spend tokens.
2. On first use, authorize model access in a browser with the same account. Git consent stays separate. Tenant policy may require administrator approval or another sign-in later.
3. Ask Copilot CLI a question. Reconnect using the saved host key. While the grant is active, an already running task can request model access without a workstation token refresh. Closing Git access leaves this grant unchanged.

## Why the extra token exchange matters

Suppose Alice creates a sandbox and the browser signs in as Bob. The name of Alice's connection proves nothing about who completed sign-in. Our [Git policy](../infra/enterprise/policies/verify-git.xml) checks the actual account with Azure DevOps. I found no documented equivalent for the Foundry Responses API. [Credential Manager's authorization context](https://learn.microsoft.com/en-us/azure/api-management/get-authorization-context-policy) exposes token response fields without guaranteeing a verified user ID. Microsoft advises clients to treat [another API's access token as opaque](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens#token-ownership).

Instead, request a user token for an API the platform owns. APIM can validate that token, check the tenant and user against the sandbox owner, then ask Entra for a Foundry token **on behalf of that same user**. A user ID, the Git token or the ACA proxy's managed identity alone cannot authorize this exchange.

```mermaid
flowchart TB
    cli["Copilot CLI in Alice's sandbox"] -->|"Responses POST"| proxy["ACA egress proxy"]
    proxy -->|"Sandbox ID and request metadata"| gateway["APIM checks the sandbox ID and grant"]
    gateway --> cm["Credential Manager renews Alice's platform token as needed"]
    cm --> check{"Does the verified user own this sandbox?"}
    check -->|"No"| deny["Deny the request"]
    check -->|"Yes"| exchange["APIM asks Entra for a Foundry user token"]
    exchange -->|"Header instruction to ACA"| proxy
    proxy -->|"Prompt with user authorization"| foundry["Foundry streams the response back through ACA"]
    foundry --> logs["Azure Monitor reports caller and token counts when available"]
```

## Platform configuration

| Component | Proposed integration |
| --- | --- |
| Entra | Use two shared app registrations for delegation, in addition to the webhook audience. A web client handles browser enrollment. A confidential platform API exposes a narrow inference scope and requests the delegated Cognitive Services permission `user_impersonation`. Arrange [downstream consent](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow#gaining-consent-for-the-middle-tier-application) up front. Protect app credentials in the platform's vault. |
| Foundry | Assign the developer group a role on the intended model account. Start by testing the narrow [Responses write action](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/ai-machine-learning). The built-in [Cognitive Services OpenAI User](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/ai-machine-learning#cognitive-services-openai-user) role grants wider access. |
| Credential Manager | Add a tenant-specific [authorization-code provider](https://learn.microsoft.com/en-us/azure/api-management/credentials-configure-common-providers) targeting the platform API. Only the trusted APIM identity may retrieve credentials. Each developer enrolls once per provider, independently of the number of sandboxes. |
| APIM | Check the [platform token](https://learn.microsoft.com/en-us/azure/api-management/validate-azure-ad-token-policy) at enrollment and on each decision. Verify signature, issuer, audience, expiry, client, scope, tenant and owner. Use [Entra's on-behalf-of flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow) with the [Responses audience](https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/responses?preserve-view=true&view=rest-microsoft-foundry-v1) `https://cognitiveservices.azure.com/.default`. Discard the downstream token after the decision. |
| ACA | Authenticate the [webhook](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress/webhook) with the existing isolated proxy identity. Accept only the approved group, active owner-bound grant and exact HTTPS Responses POST. Remove API keys and replace authorization outside the guest. Disable decision caching and deny on error. |

APIM handles credentials and request metadata. The prompt and model response travel between ACA and Foundry. Never send bearer values to the extension, guest, traces or sandbox secret store. Any guest process can use the open route. The webhook cannot inspect the model in the request body or enforce token budgets. Restrict the account's available deployments accordingly.

## Before rollout

- Test a full [Managed workspace](managed-foundry.md#acceptance-test) with each VSIX, a private checkout and an actual model turn across reconnect. Check Git and model revocation independently.
- Compare streamed Copilot requests with the [delegated usage report](delegated-usage.md). A single turn can produce multiple requests. Other clients using the same account can contribute to the same developer’s totals.
- Measure cold starts, concurrent agents, exchange latency and throttling on your APIM tier. Exercise [Conditional Access challenges](https://learn.microsoft.com/en-us/entra/identity-platform/v2-conditional-access-dev-guide), group removal and offboarding. Role changes may take time to propagate. An in-flight request can complete.
