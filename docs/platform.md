# Plan an Azure sandbox for coding agents

The platform team prepares the workspace. The developer connects with
[aca-tunnel](connect.md). The default client connects to a running Agent Host.
The deployment scripts are experiments for a dedicated test environment.
Review their permissions, costs and cleanup steps before running them.

## 1. Establish private access

The trial linked an [Azure Container Apps sandbox group](https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview)
to an ACA Express environment and configured a private endpoint.
It required no AKS cluster access. Use the sandbox API to create,
suspend and delete workspaces.

- Disable public access on the group and environment. Approve the private
  endpoint and require Entra authentication on the exposed sandbox port.
- Verify that the intended client resolves each ingress name to the
  approved private address and can reach TCP 443. A private endpoint
  alone gives a workstation no route to Azure.
- Run the [private WebSocket probe](../experiments/private-ingress/README.md)
  in a disposable group before provisioning the chosen service. Its teardown deletes the group.

Compare [network options](roadmap.md#how-to-read-the-network-drawing)
for a workstation outside the VNet. The direct corporate route remains
an acceptance test.

## 2. Prepare a workspace per task

![One VS Code conversation per .NET workspace in the Azure subscription.](workspaces.svg)

In the sample, Docker inside each sandbox starts a .NET developer
container. The Agent Host, SDK and Git checkout live together in that
container. The launcher copies the project into its own `/workspace`.
The sandbox portal shows the outer filesystem, so its `/workspace` can
be empty. Export work before replacing or deleting the container.

For AHP, use the [standalone host setup](ahp.md#host-lifecycle).
Start the host under the developer account with its own random credential.
Allow only the intended Entra principal on the private sandbox port.
The [test launcher](../experiments/private-ingress/AHP.md) automates this
on a dedicated foundation and deletes the workspace on exit.

For the SSH fallback, start with the [restricted SSH trial](../experiments/private-ingress/SSH.md)
to verify the path and build the sample. The wstunnel server accepts
only the loopback SSH destination. For interactive use, follow the
[two-workspace trial](../experiments/private-ingress/PAIR.md) with
separate developer keys, host keys and checkouts. Keep the restricted
probe account separate. The trials started the containers before VS Code
attached. Editor-managed container creation remains untested.

## 3. Hand off access and verify isolation

For AHP, issue the [map](sessions.md) and per-task host token through
separate trusted channels. Verify both the Entra and host gates.

For SSH, give the developer a session map, SSH username and host
keys over a trusted channel. Register their public key on the intended
workspace. Confirm that the other workspace rejects it. Build both
checkouts concurrently, reconnect and verify each task's branch and files.

## 4. Decide what the agent can reach

Private ingress covers the developer connection. Review outbound
access separately for repository access, dependencies, Copilot, model APIs
and tools. The [Foundry experiments](architecture.md#foundry-configuration)
cover managed identity and temporary delegated access. Review the
[remaining controls](roadmap.md#foundry-follow-up) before a multi-user pilot.

Assign owners for expiry, recovery, cost monitoring and teardown.
[Budget alerts](../experiments/private-ingress/PAIR.md#cost-and-teardown)
do not stop resources. Preserve work and remove temporary grants before
releasing a sandbox.
