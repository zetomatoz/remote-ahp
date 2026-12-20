# Private WebSocket ingress on an ACA Sandbox

For the default SSH-free transport, run the [AHP and Foundry trial](AHP.md).

For delegated access, see [how the Mac Agents window controls a sandbox
that calls the model and Foundry Toolbox as the user](TOOLBOX_USER.md).

For interactive development, see the [two-session Agents test on a Mac](MAC.md)
and the [private client isolation checks](PAIR.md). Use the [network drawing](../../docs/roadmap.md)
to choose the workstation route. The echo test below is a lower-level check.

**[SSH into a nested .NET container](SSH.md)** passed in a separate East US 2
trial. For an existing shared resource group, use the SSH runbook. The echo
workflow below provisions and deletes a disposable group.

**Result on December 15, 2026 — passed in West US 2.** A private Azure Container
Instance (ACI) opened a secure WebSocket to an Entra-protected port on a real
Azure Container Apps Sandbox. The sandbox group and its Express environment
both reported public network access disabled. No Dev Tunnel, SSH or public
sandbox URL carried the test payload.

```text
ACI client, managed identity, no inbound ports
    │  HTTPS upgrade, bearer token, private DNS
    ▼
Private endpoint on the Express environment
    │  Private Link, sandbox ingress checks tenant and object ID
    ▼
Sandbox port 8080 → Python /echo
```

| Live check | Observed |
| --- | --- |
| DNS, routing and TLS | DNS matched the endpoint's private IP. The client dialed that exact IP with the sandbox hostname and normal certificate validation. The probe subnet had default outbound access disabled and no NAT gateway. |
| Missing bearer token | HTTP 401, no upgrade |
| Invalid bearer token | HTTP 401, no upgrade |
| Allowed managed identity | HTTP 101, correct WebSocket handshake and 1 MiB of binary data echoed byte for byte |
| Quiet period | After 65 seconds without traffic, ping/pong and another message succeeded |
| New connection | Second 101 and another 1 MiB round trip. Client exited 0. |

This tests the **client-to-sandbox transport**. Azure management, file upload
and starting the fixture used separate control and data plane APIs. Those calls
were outside the private path under test. The client obtained an ingress token
from Azure's local identity endpoint. No user token was copied to the cloud.
The live probe used one allowed service principal. It did not test a different
valid identity, human conditional access, token expiry, a corporate device,
wstunnel, SSH, a Dev Container or VS Code. No network packet capture was made.

The [SSH experiment](SSH.md) adds the [wstunnel ProxyCommand](../../docs/transports.md).
The [Mac trial](MAC.md) then checks interactive attachment.

## Reproduce on a disposable subscription

Use Azure CLI, Bicep, the standalone ACA CLI, Bash and Python 3.10+.
The tested tools were Azure CLI 2.84.0, Bicep 0.36.177 and ACA 1.0.0-preview.5.
The older Bicep compiler warns BCP081 for two Microsoft.App resource types.
Azure accepted both 2026-07-01 definitions. The live experiment used staged CLI
calls. The wrapper below packages those steps for reuse. A second deployment
with the wrapper and the existing-network variant remain to be tested.

1. Confirm the signed-in tenant and active subscription. Use a **new** test
   group and a supported region. Register Microsoft.App and Microsoft.Network
   through your normal process. The private ACI variant also needs
   Microsoft.ContainerInstance and Microsoft.ManagedIdentity. You need resource
   creation rights and the Container Apps SandboxGroup Data Owner data role.
   Subscription Owner alone returned 403 on sandbox listing in this trial.
2. If you can create group-scoped role assignments and need that data role,
   set `GRANT_OPERATOR=yes` to grant it to your signed-in user **only** on the
   new sandbox group. Otherwise leave it unset. This role is independent of
   the identity allowed through the HTTPS port.
3. Run from this directory. Review the cost and cleanup notes first.

```bash
export SUBSCRIPTION='<active subscription UUID>'
export RG='rg-aca-private-echo-01'
export REGION=westus2
export CLIENT=aci
# Only if needed and approved
# export GRANT_OPERATOR=yes
bash run.sh --deploy
```

[main.bicep](main.bicep) creates an isolated VNet, two subnets, a private
DNS zone and link, an Express environment with public access disabled, and a
private endpoint and zone group. The script checks approval before linking a
**new** sandbox group. The group link is irreversible. The default address
ranges are parameters. Change them if your organization requires other ranges.
The [probe](probe.bicep) uses a one-shot container with a role-free
[managed identity](client-identity.bicep). Omit the ACI `ipAddress` block for
an outbound-only client. Azure rejected an explicit empty port list.

[sandbox.yaml](sandbox.yaml) creates one M Ubuntu sandbox with zero initial
ports, outbound deny, 15-minute idle disk suspension and deletion one day
after stopping. [ingress.py](ingress.py) uses the regional sandbox API to
create port 8080 with Entra enabled and one allowed object ID. It requires
an empty port inventory and verifies the saved policy before [echo.py](echo.py)
starts. Never fall back to anonymous mode. The echo fixture accepts only
bounded WebSocket messages. It does not implement authentication on its own.

[probe.py](probe.py) pins the destination IP, validates TLS, checks negative
responses, tests the authenticated channel and reconnects. If a deployment
times out, inspect the dedicated group before retrying. ACA apply creates a
new sandbox on each invocation. Use `az container logs` for ACI group
`aca-tunnel-echo-probe`, container `probe`. A DNS error, timeout or generic
redirect cannot prove authentication. Do not add public access to troubleshoot.

## Run from a corporate workstation

Use a separate new test group. Keep the existing network in its own group.
The existing endpoint subnet must be in the target region. Supply a linked
`privatelink.<region>.azurecontainerapps.io` zone with DNS resolution and a
private route already working from the workstation. Existing network policies,
DNS links and corporate routes remain under your network team's control.
Provisioning requires permission to join the subnet and associate the zone.

```bash
export CLIENT=workstation
export EXISTING_SUBNET_ID='<ARM ID of the private endpoint subnet>'
export EXISTING_DNS_ZONE_ID='<ARM ID of the linked zone>'
bash run.sh --deploy
```

This uses the signed-in human's object ID and an Azure CLI token for
`https://auth.adcproxy.io` held in memory. It omits the ACI client and
managed identity. Private Link protects ingress. Verify identity, token
renewal and bootstrap routes separately if public identity endpoints are
forbidden. A consumer Internet VPN alone cannot establish a no-public-hop claim.

## Cost and teardown

Allow about **$0.33 for one hour** of the fully running test at West US 2
retail rates before credits, taxes, storage, traffic and extra DNS queries.
This estimate includes M compute (~$0.151/hour), the ACA endpoint charge
($0.10/hour), Private Link (~$0.01/hour), one small ACI client (~$0.045/hour)
and roughly one day of DNS. Endpoint costs can reach **$81.84 over 31 days**
even after the sandbox stops. Review [current compute rates][price],
[endpoint charges][fees], [Private Link pricing][private-price] and [DNS pricing][dns].
Do not leave the test endpoint running under a $50 monthly target.

Run cleanup on success **and** after partial failure. It checks tags, prints
inventory and asks for the exact disposable group name. Any corporate network
and DNS resources supplied by ID must live outside this group.

```bash
bash cleanup.sh
```

If the data plane is unavailable, check the group in Azure and remove only
this test's resources through the approved tenant process. Verify the group
is gone. Do not remove another team's resources. Stopping the sandbox alone
does not release the endpoint.

[budget.bicep](budget.bicep) is separate and optional. It creates a
**subscription-wide** monthly budget in billing currency with actual alerts
at 20%, 50%, 80% and 90% and a forecast alert at 80%. Use an unused name
and an approved recipient. The amount defaults to 50. It runs independently
of the resource group, and the runner does not deploy it automatically.
[Budget alerts][alerts] can lag and cannot cap costs. Secure the parameter
file and keep it outside the repository.

```bash
az deployment sub create --subscription "$SUBSCRIPTION" --location "$REGION" \
  --template-file budget.bicep --parameters @/secure/path/budget.parameters.json
```

## Local checks

```bash
python3 -B -m unittest -v
aca sandbox validate --file sandbox.yaml
for file in *.bicep; do az bicep build --file "$file" --stdout >/dev/null || exit 1; done
bash -n run.sh && bash -n cleanup.sh
```

Loopback tests exercise the fixture, the binary protocol and policy checks.
Only the live experiment tests Azure Private Link and Entra enforcement.
See Microsoft's [sandbox ports][ports], [ingress authentication][auth] and
[private endpoints][private] guides and the [sandbox SDK][sdk].

[ports]: https://sandboxes.azure.com/docs/sandboxes/sandbox/ports
[auth]: https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth
[private]: https://sandboxes.azure.com/docs/sandboxes/private-endpoints
[sdk]: https://pypi.org/project/azure-containerapps-sandbox/1.0.0b2/
[price]: https://prices.azure.com/api/retail/prices?%24filter=armRegionName%20eq%20%27westus2%27%20and%20%28serviceName%20eq%20%27Container%20Instances%27%20or%20serviceName%20eq%20%27Azure%20Container%20Apps%27%29
[fees]: https://learn.microsoft.com/en-us/azure/container-apps/private-endpoints-with-dns#billing
[private-price]: https://azure.microsoft.com/en-us/pricing/details/private-link/
[dns]: https://azure.microsoft.com/en-us/pricing/details/dns/
[alerts]: https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets
