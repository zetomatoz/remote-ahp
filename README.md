# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Give every coding agent a remote development environment on infrastructure you control. No SSH required.**

Think GitHub Codespaces, self-hosted and agent-native. Remote AHP brings together on-demand sandbox provisioning, enterprise identity and secure connectivity from any client that speaks the [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/).

![Remote AHP provisions a sandbox and opens a secure WebSocket through an optional private endpoint. The sandbox platform can provide optional ingress and egress proxies. The egress proxy forwards approved requests to a separate AI gateway. The amber dotted path shows how the egress proxy could inject Git credentials or model API keys without exposing them to the sandbox.](docs/remote-ahp.svg)

**Reading the diagram.** The built-in integration uses ACA Sandboxes and Microsoft Entra ID. For Microsoft Foundry, the [egress policy](packages/aca-provisioning/src/policy.ts) adds a managed identity token to approved requests. The amber dotted path shows a proposed way to handle Git credentials and model API keys. Remote AHP would save a [sandbox-group secret](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress) so the proxy could add credentials to matching requests after they leave the sandbox.

[Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/), the AI gateway, self-hosted models and MCP tools illustrate other integrations. [Other OIDC providers](docs/architecture.md#other-identity-providers) need a gateway that trusts the issuer. [ACP](https://agentclientprotocol.com/) agents need a compatible host adapter.

- **Prepare the remote environment.** [Create a sandbox](#sandboxes) from VS Code and let the extension install the Agent Host and configure its connection token. You can also [connect to an existing host](#connect) running a compatible agent harness.
- **Authenticate both the developer and the connection.** On Azure Container Apps (ACA), Remote AHP obtains a Microsoft Entra access token for each connection. ACA checks the developer’s identity. The Agent Host verifies its own [connection token](docs/sandboxes.md#host-token-lifecycle).
- **Work across private networks.** Steer the agent, approve commands and review results from your editor or terminal. The bridge uses your existing network access. For [private ACA deployments](docs/architecture.md#private-networking), the workstation needs matching private DNS and an approved route to TCP 443.

## Connect

### From VS Code and the Agents Window

[Install Remote - AHP from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp). The extension includes the bridge.

1. In VS Code, run **Remote-AHP: Connect to Host...** from the Command Palette.
2. Choose a saved workspace or enter a trusted URL such as `wss://agents.example.org/ahp`. A direct URL works without Azure.
3. In the new Agents window, choose **Remote - AHP**, open the remote folder and review tool permissions. Keep the original editor open. Run **Remote-AHP: Disconnect** there when you finish.

![Connecting to a remote workspace in VS Code Agents](extensions/vscode/media/connect.gif)

### From Copilot CLI

Use the [Remote AHP CLI](docs/platforms.md#install-from-source) to connect Copilot CLI to a remote Agent Host. This Unix shell example requires `jq` and a build of Copilot CLI with [experimental AHP support](docs/connect.md#copilot-cli).

In one terminal, start the bridge with your [server URL](docs/connect.md#direct-server). Keep it running.

```sh
mkdir -m 700 "$HOME/.remote-ahp-session" &&
  remote-ahp connect wss://agents.example.org/ahp --endpoint-file "$HOME/.remote-ahp-session/endpoint.json"
```

In a second interactive terminal, pass the private endpoint directly to Copilot CLI. The URL contains a temporary token. Keep shell tracing off and never paste the URL into a command or log.

```sh
endpoint=$(jq -er .url "$HOME/.remote-ahp-session/endpoint.json") &&
  COPILOT_CLI_ENABLED_FEATURE_FLAGS=AHP_CLIENT COPILOT_AHP_URL="$endpoint" copilot --ahp=
unset endpoint
```

Exit Copilot CLI, then press **Ctrl+C** in the first terminal to stop the bridge and remove the endpoint file. Run `rmdir "$HOME/.remote-ahp-session"` to remove the empty directory.

### From any AHP client

Your client opens a local WebSocket and negotiates AHP with the remote host. Choose how it receives the private endpoint.

| How your client runs | How to connect |
| --- | --- |
| It launches Remote AHP | Run `remote-ahp connect URL --stdio` with a [private pipe](docs/connect.md#private-pipe). Read the `url` field from the first JSON line. |
| It starts independently | Read the `url` field from a [private endpoint file](docs/connect.md#endpoint-file) created with `--endpoint-file PATH`. |
| It runs on Node.js | [Embed the bridge](packages/remote-ahp/#embed-the-library) and supply credential callbacks directly. |

For an [ACA workspace](docs/connect.md#azure-sandbox), use `connect NAME` with the assigned session map and supply the host key through redirected stdin. A direct URL skips Azure authentication.

## Sandboxes

The goal is to let platform teams offer thousands of remote sandboxes with different dev containers for different projects. The first built-in provider, **Azure Container Apps Sandboxes**, provisions one sandbox per request in an existing East US 2 group and uses a [pinned dev container image](packages/aca-provisioning/assets/setup.sh).

Run **Remote-AHP: Sandboxes...** in VS Code, review the billable plan and approve creation. The extension saves the host key in Secret Storage so you can reconnect by name. Disconnecting leaves the sandbox running.

- [Create, reconnect and delete a sandbox](extensions/vscode/docs/sandboxes.md)
- [Import an ACA workspace your team prepared](extensions/vscode/README.md#use-an-assignment-from-your-operator)
- [Explore the sandbox lifecycle](docs/sandboxes.md) or [try the ACA demo](demos/vscode-aca/)

[Connection guide](docs/connect.md) · [Architecture](docs/architecture.md) · [Desktop installation](docs/platforms.md) · [MIT license](LICENSE)
