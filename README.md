# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

**Run coding agents on your own infrastructure from VS Code or any compatible AHP client.**

Keep the checkout, build tools and access to private services on the remote
host. Review commands and see results in your local editor. No SSH required.

`remote-ahp` handles authentication and connects your client to the remote
[Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/)
server over a secure WebSocket.

[VS Code extension](extensions/vscode/README.md) ·
[Download the CLI](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.2.0) ·
[Connect a client](docs/connect.md) · [Architecture](docs/architecture.md) · [Roadmap](#roadmap)

```mermaid
flowchart LR
    Client["AHP client<br/>IDE, CLI or custom tool"] <-->|Local WebSocket| Bridge["remote-ahp"]
    Bridge <-->|Secure WebSocket| Host["Agent Host<br/>AHP server"]
    Host <--> Agent["Coding agent"]
    classDef local fill:#eff6ff,stroke:#93b5e5,color:#173862
    classDef remote fill:#ecf8f5,stroke:#79b8aa,color:#164b40
    class Client,Bridge local
    class Host,Agent remote
```

For example, approve `dotnet test` in your local client. The agent runs
the tests against the remote checkout and reports the failing assertion
in the same conversation.

## Connect

[Install the VSIX for your platform](extensions/vscode/SETUP.md#install-from-vsix)
and run **Remote-AHP: Connect to Host...** from the Command Palette.
Choose a host, then [open your workspace](extensions/vscode/README.md#connect-to-your-first-host)
in the new VS Code Agents window. The extension includes the native bridge,
so you don't need a separate CLI or .NET installation.

### From the terminal

The default setup pairs **VS Code Agents** with a private **Azure Container
Apps sandbox**. Once your platform team has supplied the [session map](docs/connect.md#session-map)
and host token, sign in with an [Azure credential](docs/connect.md#azure-authentication)
and run this command.

```sh
remote-ahp connect fix < ~/.config/remote-ahp/fix.key
```

Run the printed VS Code command in another terminal. The bridge uses
Microsoft Entra ID for private ingress and a separate token for the host.
See the [Azure and Foundry example](trial/README.md) for the infrastructure.

### Bring your own server

Pass an AHP WebSocket URL in place of the workspace name. This route
needs no Azure account or session map.

```sh
remote-ahp connect wss://agents.example.org/ahp
```

For authenticated servers, [supply a token or bearer](docs/connect.md#direct-server)
through standard input. Local testing also supports `ws://127.0.0.1:PORT`.

### Bring your own client

Both routes work with an IDE, CLI or application that opens the local
WebSocket and negotiates a compatible AHP version with the host.

| Client | Add to either command |
| --- | --- |
| [VS Code Agents](docs/connect.md#vs-code-agents) | Nothing. The disposable profile is the default. |
| A client that launches the bridge | [`--stdio`](docs/connect.md#private-pipe) for a private pipe |
| A separately launched client | [`--endpoint-file PATH`](docs/connect.md#endpoint-file) for a private file |

The pipe or file carries a sensitive local URL. AHP messages travel over
the WebSocket.

## Installation

For standalone clients, [choose a package](docs/platforms.md) for Windows, macOS or Linux.
Run `remote-ahp --self-test` before connecting. The packages include
the runtime. You can also [build from source](docs/connect.md#native-build).

## Roadmap

The [standalone test](docs/validation.md#standalone-agent-host) uses a
headless .NET client. Next steps include a second Agent Host implementation,
a full CLI tool approval and direct access from a managed Windows desktop.

[Full roadmap](docs/roadmap.md) · [Desktop packages](docs/platforms.md) · [MIT license](LICENSE)
