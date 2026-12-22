# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Run coding agents inside your network. Review their work from your local editor.**

Suppose a test needs an internal API that only your development sandbox can reach. Ask the agent to run the test, review the command in VS Code and see the failing assertion in the same conversation. The checkout, build tools and API access stay on the remote host. No SSH is required.

Remote AHP connects any [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/) client to a reachable Agent Host. A local bridge handles authentication and forwards the conversation over a secure WebSocket. Your client manages sessions and approvals. The host runs the agent.

```mermaid
flowchart LR
    subgraph local["Your workstation"]
        client["VS Code Agents<br/>or another AHP client"]
        bridge["Remote AHP"]
        client <-->|Local WebSocket| bridge
    end
    subgraph remote["Your infrastructure"]
        host["Agent Host"]
        workspace["Checkout, tools<br/>and services"]
        host -->|Runs work| workspace
    end
    bridge <-->|Secure WebSocket| host
    style bridge fill:#dbeafe,stroke:#2563eb,color:#172554
```

## Connect

[Install Remote - AHP from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp). The extension includes the bridge.

1. In VS Code, run **Remote-AHP: Connect to Host...** from the Command Palette.
2. Choose a saved workspace or enter a trusted URL such as `wss://agents.example.org/ahp`. A direct URL works without Azure.
3. In the new Agents window, choose **Remote - AHP**, open the remote folder and review tool permissions. Keep the original editor open. Run **Remote-AHP: Disconnect** there when you finish.

![Connecting to a remote workspace in VS Code Agents](extensions/vscode/media/connect.gif)

## Sandboxes

Need a fresh workspace? **Remote-AHP: Sandboxes...** sets up the Agent Host, saves its key and lets you reconnect by name. The first provider supports Azure Container Apps (ACA) in an existing East US 2 sandbox group. Review the billable plan before creating a sandbox. Disconnecting leaves it running.

- [Create, reconnect and delete a sandbox](extensions/vscode/docs/sandboxes.md)
- [Import an ACA workspace your team prepared](extensions/vscode/README.md#use-an-assignment-from-your-operator)
- [Explore the sandbox lifecycle](docs/sandboxes.md) or [try the ACA demo](demos/vscode-aca/)

## Other clients and integrations

Use the [Node.js CLI](packages/remote-ahp/) to connect from a terminal or [embed the bridge](packages/remote-ahp/#embed-the-library) in your own client. Your workstation needs an approved network route to the host, including private DNS for private ACA workspaces.

[Connection guide](docs/connect.md) · [Architecture](docs/architecture.md) · [Desktop installation](docs/platforms.md) · [MIT license](LICENSE)
