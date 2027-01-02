# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Run coding agents on infrastructure you control. Review commands and results from your editor.**

Remote AHP connects an [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/) client to a remote Agent Host over a secure WebSocket. The agent works in the remote workspace. You review proposed commands and file changes locally.

## Sandboxes

**OpenShell is the default for new profiles built from this checkout.** The [Marketplace release](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) at 0.13.0 uses ACA Managed Mode. To try OpenShell now, use your team’s configured build or [install from source](extensions/vscode/docs/setup.md#install-from-vsix).

1. Run **Remote-AHP: Connect to OpenShell Sandbox** and sign in with your work account. Approve creation on the first visit.
2. In Agents choose **Remote - AHP**, open `/sandbox/workspace` and select the Foundry model. Keep the original VS Code window open and use manual approvals.
3. Run **Remote-AHP: Disconnect** to end the connection. The workspace stays on the cluster. Repeat the command from step 1 to reconnect.

[Deploy on Azure](infra/openshell/README.md) · [Configure VS Code](extensions/vscode/docs/setup.md#openshell) · [See how credentials and usage work](infra/openshell/README.md#how-a-request-works)

```mermaid
flowchart LR
    V["VS Code"] <-->|"Sign in and chat"| A["Remote AHP"]
    A <-->|"Private session"| S["OpenShell sandbox<br/>Agent Host + Copilot"]
    S <-->|"Model request"| O["OpenShell supervisor"]
    O <-->|"Shared identity"| F["Foundry"]
    O -.->|"Usage by sandbox"| T["OpenTelemetry"]
```

## Other ways to connect

Existing saved workspaces keep their original provider. You can continue to use [Azure Container Apps](docs/sandboxes.md) with a [Managed gateway](docs/enterprise.md) or [Direct Mode](extensions/vscode/docs/sandboxes.md#direct-mode) for your own projects. The [ACA walkthrough](https://zetomatoz.github.io/remote-ahp/) shows both modes and their Git permissions.

## Connect

For existing hosts, run **Remote-AHP: Connect to Host...** and choose a saved workspace or enter a trusted URL. For ACA, the bridge presents your Microsoft Entra token to the [ingress proxy](docs/architecture.md#example-with-entra-protected-aca-ingress). A gate in the sandbox checks the host key before forwarding the session to Agent Host. Agent messages bypass APIM. For [private ingress](docs/architecture.md#private-networking), your workstation also needs private DNS and a route to TCP 443.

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

[Connection guide](docs/connect.md) · [Architecture](docs/architecture.md) · [Desktop installation](docs/platforms.md) · [MIT license](LICENSE)
