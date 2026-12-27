# Remote - AHP changelog

## 0.13.0

Both editions support optional [Copilot CLI and Foundry in Managed Mode](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.13.0/docs/managed-foundry.md) with an updated gateway. Git-only setups and Direct Mode still work.

- Choose a dedicated managed identity per developer or opt into delegated access on the gateway. **Connect Managed Foundry...** authorizes your work account independently of Git. Creation verifies the required connections before provisioning.
- Review the account, deployment and identity. Reconnect uses the saved model and host key without reopening Git. Revoking Git leaves inference enabled.
- Check the approved profile and developer's Foundry connection before forwarding an interactive turn. Renewal runs outside the ACA webhook deadline. A running agent's subsequent calls still depend on timely authorization.
- Platform teams can estimate token usage by [managed identity owner](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.13.0/docs/managed-foundry.md#report-token-usage-by-developer) or [delegated caller](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.13.0/docs/delegated-usage.md).

## 0.12.0

- Managed Mode, formerly Enterprise Mode, is the default for new setups in both editions. Azure is the first implementation of the shared sandbox provider interfaces.
- Choose Direct Mode explicitly in User Settings or for one setup when the mode and gateway are unset. Disable new Direct workspaces with `sandboxes.allowDirect`. Gateway failures never trigger a switch.
- Existing gateway settings, deployment URLs and saved workspaces remain supported. See [mode selection](https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/docs/sandboxes.md#how-the-mode-is-selected).
- After a failed setup, sandbox deletion gets its own timeout even if revoking Git access takes too long. Unconfirmed cleanup stays visible in Sandboxes.
- Explore the four provider roles in the [animated walkthrough](https://zetomatoz.github.io/remote-ahp/).

## 0.11.1

- Open the [animated walkthrough](https://zetomatoz.github.io/remote-ahp/) from the Marketplace overview to explore sandbox provisioning, Git permissions and reconnect. Extension behavior is unchanged.

## 0.11.0

- Opt in to [Enterprise Mode](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.11.0/extensions/vscode/docs/sandboxes.md#enterprise-mode) on either edition. Use the platform team's API Management gateway to provision a prebuilt workspace in a shared ACA sandbox group.
- Link your own Azure DevOps account through Credential Manager. Clone in the sandbox, approve temporary Git read or push access and revoke it from VS Code.
- Direct Mode stays the default. Existing workspaces keep their provider for reconnect and deletion.

## 0.10.0

- Open a private Azure Repos HTTPS URL from **Create from Git...** or `source.git` in a YAML file. Review the repository and signed-in account before the extension reads configuration.
- Use Azure CLI or VS Code Microsoft sign-in for a single shallow checkout. Git runs in the sandbox. The Azure DevOps token stays on the workstation and reconnect requires no Git sign-in.

## 0.9.0

- Create a sandbox from a local folder, a public GitHub URL or a trusted `remote-ahp.yaml`. Review the resolved commit or upload list, automatically discovered development container and setup command.
- Use native ACA sandbox YAML and separate optional AI settings. Existing JSON profiles and direct Dev Container files still work.
- Use the selected group's Azure region for management, port verification and cleanup. An approved outbound VNet connection can accompany public or private ingress.

## 0.8.0

- Choose **Create from File...** for a trusted image-based `devcontainer.json` or a workspace profile with project files, Git, NuGet and model preferences. Both editions retain the original default container.
- New ACA sandboxes verify the client key outside the developer container. The launcher no longer writes `~/host.key` or a credential-bearing startup log. Recreate old sandboxes to adopt the change.
- Choose **Configure Sandbox Defaults...** in **Sandboxes...** to reuse an ACA group, Foundry account, managed identity and private VNet connection. Choose **Create with Other Settings...** for a one-time change.
- Review cost, access, model use and automatic deletion before creation. **Show details** displays the Azure identifiers and network policy.
- **Connect** explains which window runs the connection and where to chat.

## 0.7.0

- Both editions support **Use Azure CLI for ACA**. Use an existing Azure CLI user session to provision, connect, reconnect and delete without registering a custom Entra application.
- Each sandbox retains its original sign-in method. Azure CLI checks the user, tenant and subscription on subsequent requests. Existing Microsoft sign-in records remain compatible.
- The [setup guide](https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/docs/setup.md#azure-cli) covers switching providers, CLI prerequisites and the limits of tenant-wide consent.

## 0.6.0

- [Try the complete workflow](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.6.0/extensions/vscode/SANDBOXES.md) from Microsoft sign-in through reconnect and cleanup.
- Upgrading from Marketplace 0.3.1 installs one universal TypeScript extension. Clear any previous `remoteAhp.executable` override to use integrated sign-in and Sandboxes.
- Use **Sandboxes...** to create and delete a disposable Agent Host in an existing Azure Container Apps sandbox group. Both editions include the on-demand ACA adapter.
- Sign in with Microsoft through VS Code, verify the selected user's port access and save the host key directly in Secret Storage. Reconnect by name without a session map or local key file.
- Review private or public ingress and optional Foundry access before creation. Retry interrupted cleanup from the same profile.

## 0.5.0

- Build a separate Insiders VSIX with in-memory host registration, its own commands and settings, and no file-based fallback. The Marketplace edition continues to launch a separate Agents window.
- Import one ACA workspace, confirm its sandbox ID and save its host key in VS Code Secret Storage.
- Check Microsoft sign-in with an optional tenant and approved public application ID. Clear the preferences separately from saved keys.
- Reconnect using the saved assignment after the local key file is gone. Reject changed destinations.
- Support explicitly public East US 2 ACA ports alongside privately routed ports. Both use the same integrated bridge.
- Rejoin matching Foundry registrations after disconnect and reject conflicting sources.
- Share a single TypeScript library with the standalone Node CLI.

## 0.4.0

- Embedded the shared TypeScript bridge and packaged a single desktop VSIX.
- Added integrated Microsoft sign-in for private ACA and optional VS Code SecretStorage for host credentials.
- Retained explicit external executable overrides with independent authentication.

## 0.3.1

- Added the AI and Azure Marketplace categories alongside Other.
- Added search keywords for remote agents, self-hosted workspaces, Azure Container Apps Sandboxes and ACA Sandboxes.

## 0.3.0

- Improved WebSocket shutdown when a client or remote Agent Host disconnects.
- Added checks for invalid host URLs and authentication options before the extension prompts for a credential.
- Moved the experimental Azure Container Instances relay into a separate demo executable.
