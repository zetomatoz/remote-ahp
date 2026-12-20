# Network options and roadmap

The goal is to start a Copilot task in VS Code Agents, get a fresh .NET
workspace for that task, reconnect to the same workspace, deliver changes
for review and release the sandbox. The workstation connection should stay
private on a company network. A user can explicitly opt into sharing.

**Default AHP path.** [Test the remote Agent Host](../experiments/private-ingress/AHP.md)
over private WSS. Next, test two concurrent hosts, crossed host tokens,
reconnect after suspension and revoking an already upgraded socket.

**SSH fallback.** Two conversations completed in the [Mac trial](../experiments/private-ingress/MAC.md).
An operator prepared two sandboxes from the same sample and selected a
different SSH alias in each conversation. Both agents built and ran the
solution and wrote isolated files. The [private client trial](../experiments/private-ingress/PAIR.md)
also checked independent processes, concurrent builds, rejected keys and
reconnects. The temporary client was a test convenience for a Mac without
private connectivity. The default client still requires a private route.

## How to read the network drawing

![The test client and a home VPN cross the public internet. ExpressRoute connects an office privately. Peering connects Azure networks. All paths use a private endpoint into ACA.](network-options.svg)

An [Azure virtual network (VNet)](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-overview)
is a private network you define in Azure. The [private endpoint](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-overview)
has an IP in that network. It gives clients with a route to that IP a way
to reach the service. Creating it does not give a home computer a route.
DNS has to translate the sandbox name into that private address. Each
sandbox keeps its own name even when the endpoint address is shared.

| Where the connection starts | How it gets there | Does this part cross the public internet? |
| --- | --- | --- |
| Home Mac in our experiment | Encrypted SSH via [Azure Container Instances exec](https://learn.microsoft.com/en-us/rest/api/container-instances/containers/execute-command) to the temporary client, then wstunnel over Private Link | Yes, up to the Azure client. This gives access to the selected SSH hosts only through this adapter. ACI management permissions can separately authorize arbitrary commands. |
| Home Mac with a [point-to-site VPN](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpngateways) | A VPN app connects the computer to a gateway in the Azure network. A site-to-site VPN can instead connect a whole office. | Yes for a normal internet VPN, even though the traffic is encrypted. |
| Mac connected locally to an office with [ExpressRoute](https://learn.microsoft.com/en-us/azure/expressroute/expressroute-introduction) | The company routes to Azure over its provider's private circuit using private peering. | The private circuit avoids the public internet. A home VPN to the office would still add an internet segment. |
| Computer in a second Azure VNet | [VNet peering](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-peering-overview) connects the networks over Microsoft's backbone. A client already in the endpoint VNet needs no peering. | No for the peered segment. Reaching that computer from home is a separate question. |

These are alternatives for reaching the endpoint. A company may also combine
an ExpressRoute connection to a central VNet with peering to another VNet.
Routing, gateway transit, DNS and firewall rules must be verified on that
specific network. We provisioned no VPN, peering or ExpressRoute circuit.

**Privacy boundary.** The green segment is the authenticated client-to-ACA
connection. The orange segment is a public management endpoint used only
for the Mac experiment. The experiment also used public identity, setup and
[Copilot APIs](https://docs.github.com/en/copilot/reference/copilot-allowlist-reference).
The data route to ACA is a different decision from model access. If policy
forbids all public destinations, this setup does not meet it. The client uses wstunnel for every sandbox connection.

## Foundry follow-up

[Experiment D](architecture.md#validation-record) verified one delegated
session. Before sharing this setup, test grant expiry during a turn,
independent cleanup after controller failure, two concurrent users with
separate grants, and authorization at a protected downstream MCP service.

## What to tackle next

1. **Validate the company network.** Start on an approved machine with
   private connectivity. Verify private DNS, a matching route and the
   actual firewall path. Run the default adapter directly without the
   temporary client. Check access with an authorized Entra user and deny
   a valid but unauthorized user. Keep public ingress disabled. Confirm
   the transport stays private with network evidence and a negative test.
2. **Connect the launcher to Agents.** The [keyless task trial](../experiments/private-ingress/KEYLESS.md)
   now assigns a sandbox, ingress hostname, keys, alias and checkout to a
   named task. Validate automatic allocation at conversation start, collision
   handling across controllers and recovery from interrupted launches.
   One Mac Agents conversation passed the private Foundry test with a
   visible MCP result and .NET build. A second trial passed with remote
   MCP through [Foundry Toolbox](../experiments/private-ingress/KEYLESS.md#mac-agents-to-foundry-toolbox).
   Repeat with two concurrent keyless sessions. Verify each model and tool
   call against its assigned sandbox, then test a private MCP backend.
3. **Make the workspace reproducible.** Test a representative .NET solution
   with its devcontainer definition. The experiment started Docker children
   itself. Separately test VS Code-managed creation, rebuild and reopening
   from a suitable host. Keep the Docker socket outside the developer
   workspace. Include build, tests, debugging and a model-backed edit.
4. **Test real work and recovery.** Run overlapping tasks. Confirm that
   suspension, restart and authentication renewal preserve the correct
   assignment. Deliver each change on its own branch for review, then
   test merge conflicts and recovery before deleting any workspace.
5. **Set operating limits before wider use.** Use least privilege, key
   expiry, per-task audit records, timeouts, allocation limits and a
   cleanup job independent of the Mac. Test cost controls on orphaned
   resources. Keep [alerts and teardown](../experiments/private-ingress/PAIR.md#cost-and-teardown)
   separate. Billing notifications do not stop resources.
