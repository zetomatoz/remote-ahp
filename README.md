# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Give every coding agent a remote development environment on infrastructure you control. No SSH required.**

**[Watch the animated walkthrough](https://zetomatoz.github.io/remote-ahp/)** · Compare Direct and Enterprise Mode, follow a Git request and see what happens when your laptop disconnects.

Think GitHub Codespaces, self-hosted and agent-native. Remote AHP brings together on-demand sandbox provisioning, enterprise identity and secure connectivity from any client that speaks the [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/).

![Remote AHP provisions a sandbox and sets egress policies. AHP messages flow through ingress to the server in the dev container. The sandbox platform provides the optional proxies and external secret vault.](docs/remote-ahp.svg)

AHP messages travel both ways through the [ingress proxy](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth). Remote AHP [configures and verifies the egress policy](packages/aca-provisioning/src/workspace.ts) so the proxy can add a managed identity token to approved Foundry requests. Optional [workspace profiles](docs/workspace-profiles.md) can use a group identity for Azure Repos and Azure Artifacts, or reference an existing sandbox-group secret for GitHub.

Remote AHP provisions Azure Container Apps (ACA) Sandboxes. [Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/), other microVMs, OpenRouter and Ollama are examples of possible integrations. [Other OIDC providers](docs/architecture.md#other-identity-providers) need a gateway that trusts the issuer. [ACP](https://agentclientprotocol.com/) agents need a compatible host adapter.

- **Prepare the remote environment.** [Create a sandbox](#sandboxes) from VS Code and let the extension configure the connection token and [start the Agent Host inside the dev container](packages/aca-provisioning/assets/start.sh). You can also [connect to an existing host](#connect) running a compatible agent harness.
- **Authenticate both the developer and the connection.** On ACA, Remote AHP obtains a Microsoft Entra access token for each connection. ACA checks the developer’s identity. A listener outside the developer container verifies the [host key](docs/sandboxes.md#host-token-lifecycle) and uses a separate credential to reach Agent Host.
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

**Direct Mode** is the default. You manage your sandbox and choose the project. Version 0.11.0 adds [Enterprise Mode](docs/enterprise.md) for teams sharing a sandbox group. Azure API Management creates the approved workspace. Git clones, pulls and pushes inside the sandbox using time-limited access under the developer’s identity. [Set up either VS Code edition](extensions/vscode/docs/sandboxes.md#enterprise-mode).

**Direct Mode with Azure Container Apps Sandboxes** creates a Linux microVM inside an existing sandbox group. Agent Host and your tools run in one Docker container called `ahp-workspace`. With no project selected you get the `azure-dev` disk and a [pinned Microsoft base image](packages/aca-provisioning/src/environment.ts).

Run **Remote-AHP: Sandboxes...** in VS Code. You can [set the group and optional Foundry defaults once](extensions/vscode/docs/setup.md#sandbox-defaults). Choose **Create Sandbox...**, review the billable plan and approve creation. The extension saves the host key in Secret Storage so you can reconnect by name.

**Try a .NET workspace.** In [Remote - AHP 0.11.0](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp), select **Create from Folder...** and choose [demos/dotnet](demos/dotnet/). The extension reads [remote-ahp.yaml](demos/dotnet/remote-ahp.yaml), discovers the dev container and shows the files and package access for review. It gets the region from your group. For 0.8.0 in East US 2, use **Create from File...** with [sandbox.json](demos/dotnet/sandbox.json).

**Prefer Git?** Use **Create from Git...** for [private Azure Repos](docs/workspace-profiles.md#private-azure-repos) or public GitHub. Paste an HTTPS clone URL. Remote AHP uses your selected account for Azure Repos and checks out the reviewed commit in the sandbox. You can start without a local clone. [Project configuration](docs/workspace-profiles.md) explains how to select a revision, use a native ACA manifest or keep AI preferences separate. The [scripted demo](demos/dotnet/) tests an edit, a local commit and reconnect. Add [`--prompt`](demos/dotnet/#send-a-prompt-to-foundry) to check inference.

**Connect** in the Marketplace edition [opens a separate Agents window](extensions/vscode/docs/sandboxes.md#why-does-connect-open-another-window) for chat. Keep the original VS Code window open to maintain the connection. **Disconnect** leaves the sandbox running.

- [Create, reconnect and delete a sandbox](extensions/vscode/docs/sandboxes.md)
- [Import an ACA workspace your team prepared](extensions/vscode/README.md#use-an-assignment-from-your-operator)
- [Explore the sandbox lifecycle](docs/sandboxes.md) or [try the ACA demo](demos/vscode-aca/)

[Connection guide](docs/connect.md) · [Architecture](docs/architecture.md) · [Desktop installation](docs/platforms.md) · [MIT license](LICENSE)
