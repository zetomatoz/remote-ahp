# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Run any compatible AHP agents on your own remote infrastructure from any compatible AHP client.** **No SSH required!**.

`remote-ahp` handles authentication and connects your client to the remote
[Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/)
server over a secure WebSocket.

[Install in VS Code](#install-in-vs-code) ·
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

### Install in VS Code

In VS Code desktop 1.151 or later, open **Extensions**, search for
[Remote - AHP](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) and select **Install**. Or run this command from a terminal.

```sh
code --install-extension zetomatoz.remote-ahp
```

The extension includes the native bridge. You don't need a separate CLI
or .NET installation. You can also [install from a VSIX](extensions/vscode/SETUP.md#install-from-vsix).

To connect to a running Agent Host, open the Command Palette and run
**Remote-AHP: Connect to Host...**. Choose a saved host or enter its
secure WebSocket URL. In the new Agents window, select **Remote - AHP**
and [open your workspace](extensions/vscode/README.md#connect-to-your-first-host).

### Try a demo

The [default VS Code demo](demos/vscode-aca/) connects directly to public
ACA Sandboxes and Foundry endpoints. In the [end-to-end run](docs/validation.md#public-endpoints),
one **Allow Once** approval let Copilot CLI run a test in the sandbox.
Copilot correctly reported the deliberate failure and exit code 2.

The public demo uses Entra authentication for ingress and managed identity
for inference. The [private networking demo](demos/vscode-aca/private-networking/)
adds an ACI relay. Both use a separate demo executable built from source.

### From the terminal

The packaged client pairs **VS Code Agents** with a private **Azure Container
Apps sandbox**. Once your platform team has supplied the [session map](docs/connect.md#session-map)
and host token, sign in with an [Azure credential](docs/connect.md#azure-authentication)
and run this command.

```sh
remote-ahp connect fix < ~/.config/remote-ahp/fix.key
```

Run the printed VS Code command in another terminal. The bridge uses
Microsoft Entra ID for private ingress and a separate token for the host.
See the [demo catalogue](demos/) for the two network configurations.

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
The packages include the runtime. Run `remote-ahp --help` to see the available
options, or [build and test from source](docs/connect.md#native-build).

## Roadmap

Next, automate public demo setup and verify the caller identity in Foundry
logs. Then repeat the same test with Docker Sandboxes and a different agent
harness, changing one component at a time.

[Full roadmap](docs/roadmap.md) · [Desktop packages](docs/platforms.md) · [MIT license](LICENSE)
