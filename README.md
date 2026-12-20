# Remote AHP

**Connect any compatible AHP client to remote coding agents without SSH.**

Use an IDE, a CLI or a custom tool that speaks the
[Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/).
The remote Agent Host is the AHP server. It exposes one or more coding
agents. `remote-ahp` handles network access and authentication, so you
can switch clients without changing how you reach the host.

[Download for Windows, macOS or Linux](https://github.com/zetomatoz/remote-ahp/releases/latest) ·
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

## Compatibility

- **Client** — Open a local WebSocket and negotiate a shared AHP version
  with the server. The bridge forwards JSON-RPC messages unchanged.
- **Server** — [v0.1.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.1.0)
  connects to an Agent Host behind private Azure Container Apps ingress.
  It requires Microsoft Entra ID and a host token. Support for other
  deployments is [planned](docs/roadmap.md#4-support-more-ahp-servers).

## Connect a client

[Install the bridge](docs/platforms.md) on the same machine as your client.
Configure [Azure access](docs/connect.md#azure-authentication) and a
[session map](docs/connect.md#session-map). For a workspace named `fix`,
choose how the client gets its local WebSocket URL.

| Client integration | Command |
| --- | --- |
| Your tool launches the bridge and reads a [private pipe](docs/connect.md#private-pipe) | `remote-ahp connect fix --stdio` |
| Your client reads an [endpoint file](docs/connect.md#endpoint-file) | `remote-ahp connect fix --endpoint-file PATH` |
| You want a disposable [VS Code Agents profile](docs/connect.md#vs-code-agents) | `remote-ahp connect fix --vscode` |

Supply the host token through standard input. Keep the local URL private.
The pipe and file carry connection details only. AHP runs over WebSocket.

## Roadmap

The goal is to switch clients, agents and hosting platforms independently.
Next steps include testing a CLI without an IDE, a second Agent Host
implementation and direct access from a managed Windows desktop.

[Validation results](docs/validation.md) cover 47 offline checks per package
and two earlier live sessions with VS Code Agents and Microsoft Foundry.

[Full roadmap](docs/roadmap.md) · [Azure example](trial/README.md) ·
[Build from source](docs/connect.md#native-build) · [MIT license](LICENSE)
