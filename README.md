# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Run coding agents on infrastructure you control. Review commands and results from your editor.**

Remote AHP connects an [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/) client to a remote Agent Host over a secure WebSocket. The agent works with the remote checkout, tools and private services. No SSH server is required.

In VS Code, [create an Azure Container Apps (ACA) sandbox](#sandboxes) or [connect to an existing host](#connect). In Managed Mode, Git can pull and push as you without giving the sandbox your Azure DevOps token.

**[Watch the animated walkthrough](https://zetomatoz.github.io/remote-ahp/)** · Compare both modes, follow a Git request and see what happens when your laptop disconnects.

## Managed or Direct Mode?

These are Remote AHP choices for **who provisions a sandbox and controls Git access**. Azure is the first [provider](docs/architecture.md#sandbox-providers). Both modes create an ACA sandbox and use the same bridge for agent sessions.

> **Upgrading?** Since 0.12.0, Enterprise Mode is called Managed Mode and is the default for new sandboxes. [Existing workspaces keep their provider.](extensions/vscode/docs/sandboxes.md#how-the-mode-is-selected) Version 0.13.0 adds [Copilot CLI and Foundry in Managed Mode](docs/managed-foundry.md). Your platform team must enable inference on the gateway.

![Managed Mode uses a gateway for provisioning and authorization. Git transfers data through ACA egress directly to Azure Repos. Direct Mode relays one checkout through the workstation. Both connect the local bridge to Agent Host through ACA ingress.](docs/remote-ahp.svg)

| Decision | [Managed Mode](docs/enterprise.md) · default | [Direct Mode](extensions/vscode/docs/sandboxes.md#direct-mode) · explicit choice |
| --- | --- | --- |
| Provisioning | Your team’s Azure API Management (APIM) gateway creates the sandbox and records its owner. | The extension uses your ACA management permissions. |
| Workspace | The platform selects the image and repository. | You choose a folder, repository or [project file](docs/workspace-profiles.md) for a Docker dev container. |
| Private Azure Repos checkout | Git exchanges data with Azure Repos through the ACA egress proxy, bypassing APIM and your workstation. | Your workstation relays a [one-time shallow fetch](docs/workspace-profiles.md#private-azure-repos) in memory. No local clone is needed. |
| Later Git access | Grant read for 15 minutes or read and push for 2 minutes. Repository permissions and branch policies still apply. | The developer checkout grants no ongoing access. |
| Model inference | The platform can opt into [Copilot CLI and Foundry](docs/managed-foundry.md) using a dedicated managed identity per developer or your delegated work account. | [Copilot CLI can use Foundry](docs/workspace-profiles.md#copilot-cli-and-foundry) with a managed identity. |

### Where does credential injection happen?

**Managed Mode.** You authorize a personal Azure DevOps connection in APIM Credential Manager. APIM [sets the sandbox egress policy](infra/enterprise/policies/sandbox.xml) to deny outbound traffic by default. During a Git access window, the [ACA egress proxy calls the APIM webhook](docs/enterprise.md#how-it-works) for each matching request using the proxy’s managed identity.

1. **APIM** checks the owner, repository, operation and grant deadline.
2. **Credential Manager** supplies or refreshes your token. APIM verifies that the Azure DevOps account matches the owner and tells the proxy to set the `Authorization` header.
3. **The ACA proxy** adds that header to the approved request outside the sandbox. Azure Repos sees your identity. Your Git token stays out of the workspace and the sandbox group’s secret store.

**Managed inference is independent of Git.** The ACA proxy sends requests to Foundry and adds the token outside the sandbox. Closing Git access leaves inference available. Your team chooses how to attribute usage.

- **Managed identity.** ACA obtains the token. The [usage report](docs/managed-foundry.md#report-token-usage-by-developer) maps the identity to its assigned developer.
- **Delegated access.** With your separate consent, APIM verifies the sandbox owner and obtains a Foundry token on your behalf. Foundry diagnostics can [report usage by your Entra user ID](docs/delegated-usage.md). Any process in the sandbox can make billable requests as you.

**Direct Mode.** Your workstation adds the Azure DevOps token during the one-time checkout. Separately, the extension [sets and verifies ACA egress rules](packages/aca-provisioning/src/workspace.ts) for optional integrations. The proxy can use a managed identity for Foundry, [Azure Repos or Azure Artifacts](docs/workspace-profiles.md#azure-repos-and-azure-artifacts). For [private GitHub](docs/workspace-profiles.md#github), it can reference an existing secret that an operator manages in the sandbox group.

## Connect

For ACA, the bridge presents your Microsoft Entra token to the [ingress proxy](docs/architecture.md#example-with-entra-protected-aca-ingress). A gate in the sandbox checks the host key before forwarding the session to Agent Host. Agent messages bypass APIM. For [private ingress](docs/architecture.md#private-networking), your workstation also needs private DNS and a route to TCP 443.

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

Run **Remote-AHP: Sandboxes...** in VS Code. Both modes ask you to review the billable plan and save the verified host key in VS Code Secret Storage. Reconnecting by name uses the saved key and a current Entra token. It leaves Git permissions unchanged.

### Managed Mode

Your platform team [deploys APIM and a dedicated sandbox group](docs/enterprise.md#platform-setup). Developers must have no direct management rights on this group, or they could bypass the ownership checks.

1. [Configure the gateway](extensions/vscode/docs/sandboxes.md#managed-mode) and choose **Connect Managed Git...**. Authorize Azure DevOps with the same work account.
2. Only for delegated inference, choose **[Connect Managed Foundry...](extensions/vscode/docs/sandboxes.md#optional-foundry-sign-in)** and authorize the same account in your browser.
3. Choose **Create Managed Sandbox...**. Review the repository and any Foundry deployment and identity. Git clones the default branch into `/workspace`. APIM closes the initial read window before Agent Host starts. If a model was offered, select **Copilot CLI** and that deployment in Agents.
4. Use **Managed Git Access...** to grant or revoke access. Run Git inside the sandbox using a shell or agent your platform provides. You can edit and commit with Git access closed.

**Disconnecting does not revoke Git access.** Any process in the sandbox can use the open window until it expires or you revoke it. Choose **Revoke Git access** when you finish.

### Direct Mode

If no gateway or mode is configured, choose **Use Direct Mode for This Setup...** when permitted. For repeated use, set `remoteAhp.sandboxes.mode` to `direct` in User Settings. A failed, denied or cancelled Managed operation never switches to Direct.

[Set your existing group and optional Foundry defaults](extensions/vscode/docs/setup.md#sandbox-defaults), then choose a starting point.

- **Create Sandbox...** starts an empty workspace on the `azure-dev` disk. Agent Host and your tools run in the `ahp-workspace` container with a [pinned Microsoft base image](packages/aca-provisioning/src/environment.ts).
- **Create from Folder...** lets you try [demos/dotnet](demos/dotnet/). The extension reads [remote-ahp.yaml](demos/dotnet/remote-ahp.yaml), discovers the dev container and shows the files and package access for review. The [scripted demo](demos/dotnet/#send-a-prompt-to-foundry) can also test inference with `--prompt`.
- **Create from Git...** accepts a private Azure Repos or public GitHub HTTPS URL. Review the resolved commit before checkout.

### Reconnect and cleanup

**Connect** in the Marketplace edition [opens a separate Agents window](extensions/vscode/docs/sandboxes.md#why-does-connect-open-another-window). Keep the original VS Code window open for the live session. **Disconnect** leaves the sandbox running. Use **Delete Sandbox...** to remove it.

- [Create, reconnect and delete a sandbox](extensions/vscode/docs/sandboxes.md)
- [Import an ACA workspace your team prepared](extensions/vscode/README.md#use-an-assignment-from-your-operator)
- [Explore the sandbox lifecycle](docs/sandboxes.md) or [try the ACA demo](demos/vscode-aca/)

[Connection guide](docs/connect.md) · [Architecture](docs/architecture.md) · [Desktop installation](docs/platforms.md) · [MIT license](LICENSE)
