# Remote AHP

**Connect any compatible AHP client to remote coding agents without SSH.**

Use an IDE, a CLI or a custom tool that speaks the
[Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/).
The remote Agent Host is the AHP server. It exposes one or more coding
agents. `remote-ahp` handles network access and authentication, so you
can switch clients without changing how you reach the host.

[Download v0.2.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.2.0) ·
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

In VS Code, install the [Remote - AHP extension](extensions/vscode/README.md)
and run **Remote-AHP: Connect to Host...**. The platform-specific VSIX
includes the native bridge and opens a separate Agents window. No separate
CLI or .NET installation is required.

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
