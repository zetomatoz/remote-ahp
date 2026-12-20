# Remote AHP

**Run coding agents in your own Azure network. Keep your editor local.**

Ask VS Code Agents why a test failed. You approve `dotnet test` locally,
the agent runs it in a private Azure Container Apps sandbox, and the
failing assertion comes back to your editor.

[Download for Windows, macOS or Linux](https://github.com/zetomatoz/remote-ahp/releases/latest) ·
[Architecture](docs/architecture.md) · [Roadmap](#roadmap)

![Two tasks in VS Code, each with its own checkout in an Azure sandbox connected over Private Link.](docs/workspaces.svg)

`remote-ahp` is a native bridge for the **Agent Host Protocol (AHP)**.
It forwards JSON-RPC messages over secure WebSockets. Microsoft Entra ID
controls access to private ingress, and each Agent Host checks its own
token. There’s no SSH connection or port forwarding.

Your platform team controls the sandbox image, network access and model
endpoint. To integrate another AHP client, use the [private pipe or
endpoint file](docs/connect.md#other-ahp-clients).

## Connect VS Code Agents

[Choose a desktop package](docs/platforms.md) and run its offline
self-test. The packages include the .NET runtime. On a [Windows VDI](docs/platforms.md#windows-vdi),
run the bridge and VS Code in the same desktop session.

To connect, you need private DNS and routing, an [authorized Azure identity](docs/connect.md#azure-authentication)
and a [session map and host token](docs/connect.md#session-map). These
examples run from the extracted package directory and assume a workspace
named `fix` with a model already configured.

**Windows PowerShell**

```powershell
Get-Content -LiteralPath "$HOME/.config/remote-ahp/fix.key" |
    .\remote-ahp.exe connect fix --vscode
```

**macOS and Linux**

```sh
./remote-ahp connect fix --vscode < "$HOME/.config/remote-ahp/fix.key"
```

In a second terminal, run the printed `code --agents` command. Select
**Remote - AHP** and open `/workspace`. For a fresh host, see
[Microsoft Foundry setup](docs/connect.md#foundry).

## Validation

[v0.1.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.1.0)
passed 47 offline checks per package across Windows, macOS and Linux.
An earlier macOS build completed [two live VS Code sessions](docs/validation.md)
with private Foundry through a temporary Azure relay. A direct connection
from a managed Windows VDI is still unverified.

## Roadmap

The goal is one native executable that works across editors and model providers.

1. Verify corporate sign-in and direct private access from a Windows VDI.
2. Make the [.NET and Foundry trial](trial/README.md) reproducible from setup through cleanup.
3. Test isolation across concurrent workspaces, then connect a second AHP client and model provider.

[Design diagrams and acceptance criteria](docs/roadmap.md) ·
[Build from source](docs/connect.md#native-build) · [MIT license](LICENSE)
