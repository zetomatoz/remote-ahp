# aca-tunnel

Give each coding task a .NET workspace in your own Azure subscription.
Use the VS Code Agents window on your workstation while the agent, checkout
and build run together in an Azure Container Apps sandbox.

![Two VS Code tasks connect over Private Link to separate .NET workspaces in Azure.](docs/workspaces.svg)

The default client carries the **Agent Host Protocol (AHP)** over a private,
Entra-authenticated WebSocket. It needs no SSH daemon, SSH key or wstunnel
process. Teams that need an OpenSSH session can explicitly select
[SSH over wstunnel](docs/connect.md#configure-ssh).

## Connect to an existing workspace

With the [client installed and a private route](docs/connect.md), start the
adapter and run the VS Code command it prints.

```sh
aca-tunnel --session fix --sessions-file "$HOME/.config/aca/sessions.json" \
  --connection-token-file "$HOME/.config/aca/fix.key"
```

Select **ACA Agent** and open `/workspace`. Your platform team supplies the
session map and a separate Agent Host credential. AHP can run tools and
expose terminals or files, so the sandbox still needs an execution policy.

## Verify the design

The [Azure end-to-end test](experiments/private-ingress/AHP.md) starts a
disposable sandbox and a VNet client. It asks a real Copilot session backed
by Microsoft Foundry to reproduce a failing xUnit assertion. It checks the
approval, terminal output and answer before deleting the trial resources.

The direct client requires private DNS and routing. The [desktop trial](docs/ahp.md)
used an opt-in public Azure management hop from a Mac without that route.
The VS Code WebSocket integration is experimental.

[Platform setup](docs/platform.md) · [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md) · [Contributing](docs/contributing.md) · [MIT license](LICENSE)
