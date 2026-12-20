# aca-tunnel

Run coding agents in your own Azure subscription. Keep VS Code on your
workstation and give each task a separate checkout, build environment
and Agent Host in Azure Container Apps.

![Two VS Code tasks connect to isolated workspaces over Private Link.](docs/workspaces.svg)

The client carries the **Agent Host Protocol (AHP)** over a secure WebSocket.
Microsoft Entra ID controls access to the private endpoint. A separate
credential selects the remote Agent Host. No SSH server or forwarding port
is required on the workstation network.

## Try the client

With the .NET 10 SDK, run the offline test from this checkout.

```sh
dotnet run --file aca-tunnel.cs -- --self-test
```

[Publish a native executable](docs/connect.md#native-build) or run the
same file directly. For a live connection, use Azure CLI or a [managed identity](docs/connect.md#direct-managed-identity-on-an-azure-vm) and
obtain a session map and host credential from your platform team.

```sh
dotnet run --file aca-tunnel.cs -- --session fix \
  --sessions-file "$HOME/.config/aca/sessions.json" < "$HOME/.config/aca/fix.key"
```

Open the VS Code command it prints, select **ACA Agent** and open
`/workspace`. Use a host with a configured model or follow the
[Foundry setup](docs/connect.md#foundry).

## Status

The macOS arm64 NativeAOT build completed a real VS Code Agents turn
against private Microsoft Foundry. The desktop test used a temporary
Azure relay with a public management hop. A directly routed corporate
workstation and other operating systems still need validation.

[Connect](docs/connect.md) · [Architecture](docs/architecture.md) ·
[Reproduce the Azure trial](trial/README.md) · [Results](docs/validation.md) · [MIT license](LICENSE)
