# aca-tunnel

Give each coding agent its own workspace in your Azure subscription.
Connect from VS Code Agents or OpenSSH to an Azure Container Apps sandbox
without opening a public SSH port.

![Two VS Code tasks connect over Private Link to separate .NET workspaces in Azure.](docs/workspaces.svg)

## Why run agents in your own Azure environment?

One agent can fix a bug while another adds tests to the same repository.
Each gets a separate checkout, build directory and running processes.
Reconnect to the same task by choosing its SSH alias.

Your platform team chooses the development image, controls access through
Microsoft Entra ID and routes SSH over Azure Private Link. Developers keep
their editor and SSH workflow. You can use your existing Azure network
and identities without adopting a separate hosted workspace service.

In a [Microsoft Foundry trial](docs/architecture.md#validation-record),
we traced all 17 model and tool requests from one agent session to the
developer who started it.

## Get started

**Already have a sandbox?** [Connect your workstation](docs/connect.md).
The `aca-tunnel` client connects to a running workspace using SSH over
`wstunnel`. It needs private DNS and a route to the Azure private endpoint.

**Setting up Azure?** Start with the [platform guide](docs/platform.md).
It covers networking, sandbox provisioning and the sample .NET workspace.

## Project status

This is a working prototype. Two VS Code Agents sessions built and tested
the same .NET project independently. The desktop trial used a temporary
relay over a public Azure management endpoint. Direct access from a corporate workstation still needs validation.

[Architecture and test results](docs/architecture.md) · [Roadmap](docs/roadmap.md) · [Contributing](docs/contributing.md) · [MIT license](LICENSE)
