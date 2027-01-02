# Remote - AHP Insiders

This experimental VSIX runs the bridge inside the **VS Code Insiders Agents window**. It passes the temporary local token to VS Code in memory. It never creates the Marketplace edition's temporary settings file. Microsoft can change or remove the [proposed API](https://code.visualstudio.com/api/advanced-topics/using-proposed-api#sharing-extensions-using-the-proposed-api).

[OpenShell](setup.md#openshell) is the default for new profiles in this build. Configure `remoteAhpInsiders.openShell` or use the private VSIX from your operator. Run **Remote-AHP Insiders: Connect to OpenShell Sandbox**, sign in with Microsoft and open `/sandbox/workspace` in Agents.

For ACA [Managed Mode](sandboxes.md#managed-mode), set `remoteAhpInsiders.sandboxes.mode` to `managed`. Configure the `remoteAhpInsiders` user settings and run **Remote-AHP Insiders: Sandboxes...** from Agents. Use **Connect Managed Git...** and **Create Managed Sandbox...** with your platform gateway. The two editions keep separate assignments and credentials.

**Managed Foundry inference.** Use the [Insiders VSIX](#install-and-connect) for 0.13.0 or later and an [updated gateway](../../../docs/managed-foundry.md). A managed identity needs no personal model sign-in. For delegated access, run **Remote-AHP Insiders: Sandboxes... → Connect Managed Foundry...** in Agents and [authorize your work account](sandboxes.md#optional-foundry-sign-in) separately from Git. Check the deployment and identity before creation. Any sandbox process can incur charges attributed to you, even after Git access closes.

For [Direct Mode](sandboxes.md#direct-mode), set `remoteAhpInsiders.sandboxes.mode` to `direct` when allowed or choose **Use Direct Mode for This Setup...** if offered. Both editions share the same [project reader](../../../docs/workspace-profiles.md). Select the [.NET folder](../../../demos/dotnet/), an [Azure Repos](../../../docs/workspace-profiles.md#private-azure-repos) or public GitHub HTTPS URL, or a project YAML file. Set `remoteAhpInsiders.sandboxes.aca.workspaceProfile` to reuse a local file.

## Install and connect

Confirm your organization permits both sideloading and the proposal.

1. Build both packages [from source](setup.md#build-from-source), download the `remote-ahp-vscode-insiders` artifact from a trusted [Desktop clients build](https://github.com/zetomatoz/remote-ahp/actions/workflows/clients.yml) or select the Insiders VSIX from a matching [GitHub prerelease](https://github.com/zetomatoz/remote-ahp/releases) when available. Extract any artifact ZIP.
2. Install in the default Insiders profile. Use **Extensions: Install from VSIX...** or run the first two commands below from the repository root for a local build. Quit all Insiders windows before the last command.

   ```sh
   version=$(node -p "require('./extensions/vscode/package.json').version")
   code-insiders --install-extension "dist/remote-ahp-insiders-$version.vsix"
   code-insiders --agents --enable-proposed-api=zetomatoz.remote-ahp-insiders
   ```

3. For a persistent opt-in, use **Preferences: Configure Runtime Arguments** in Insiders. Add `"enable-proposed-api": ["zetomatoz.remote-ahp-insiders"]` to `argv.json` and restart. Only enable this extension ID. Remove the entry and restart to withdraw access.
4. In the [Agents window](https://code.visualstudio.com/docs/agents/run/agents-window-configuration#use-vs-code-extensions-in-the-agents-window), confirm **Remote - AHP Insiders** is enabled. Keep `chat.remoteAgentHostsEnabled` enabled. Use manual approvals with `chat.tools.terminal.enableAutoApprove` and `chat.tools.global.autoApprove` set to `false`. The extension checks the current profile without rewriting it.
5. For ACA, use [Microsoft sign-in](setup.md#microsoft-sign-in) or [Azure CLI](setup.md#azure-cli) if available in Agents with the **Remote-AHP Insiders** command prefix. Use [Sandboxes](setup.md#sandboxes) for a fresh workspace or **Remote-AHP Insiders: Import ACA Workspace...** for a prepared assignment. For a direct host, skip this step.
6. Run **Remote-AHP Insiders: Connect to Host...** in Agents. Choose OpenShell, select the assignment or enter a trusted direct URL. Choose **Remote - AHP Insiders** in the environment picker. If automatic connection is disabled, connect the registered host in Agents. Run **Remote-AHP Insiders: Disconnect** in this window before reconnecting.

**If registration fails**, check the Insiders version, window, opt-in and **Remote-AHP Insiders: Show Connection Log**. The extension closes the bridge on registration failure. It never creates a profile as a fallback. Installing the Marketplace VSIX in Insiders still uses the file-based path. See [security tradeoffs](../../../docs/architecture.md#choosing-a-mitigation).

**For optional Foundry model registration in either mode**, review `chat.agentHost.byokModels.enabled` and `chat.agentHost.byokModels.directEndpoints.enabled` with your operator. If required and approved, enable both experimental settings in your Insiders profile. Insiders leaves your settings unchanged. The Marketplace launcher enables both in its isolated profile. You can skip these settings for a connection-only test.

Use `remoteAhpInsiders.hosts` for saved destinations. Leave `remoteAhpInsiders.executable` empty for either integrated sign-in method. Each sandbox keeps its original method for reconnect and deletion. A missing proposal or a failed registration stops the connection. There is no automatic switch to file-based registration.

## Using the sandbox walkthrough

For ACA, follow the [sandbox walkthrough](sandboxes.md) in Agents. The local registration stays in memory. The remote host key stays in Secret Storage for reconnect.

In **Direct Mode** only, use **Remote-AHP Insiders: Sandboxes... → Configure Sandbox Defaults...** to set the [group and optional model settings](setup.md#sandbox-defaults) under `remoteAhpInsiders.sandboxes.aca`. These values are independent of the Marketplace edition. Use **Create from File...** for a [workspace profile](../../../docs/workspace-profiles.md) or set `remoteAhpInsiders.sandboxes.aca.workspaceProfile` to its absolute path.

**Connect** adds **Remote - AHP Insiders** to the environment picker in the current Agents window. Select it and open `/workspace` for ACA or `/sandbox/workspace` for OpenShell. Run **Disconnect** in the same window. Skip the walkthrough's step to close the separate window.

## Choose an edition

| | Marketplace | Insiders VSIX |
| --- | --- | --- |
| Extension ID | `zetomatoz.remote-ahp` | `zetomatoz.remote-ahp-insiders` |
| Command Palette | **Remote-AHP** | **Remote-AHP Insiders** |
| Settings prefix | `remoteAhp` | `remoteAhpInsiders` |
| Connect and Disconnect | Original editor window | Insiders Agents window |
| Local token | Temporary profile file | In-memory registration, requires explicit opt-in |
| Updates | Marketplace or replace your local VSIX | Install a reviewed replacement VSIX |

Both extensions can be installed together. Choose the commands for the edition you intend to use. They have independent saved keys, imports and sign-in preferences. If you need the same ACA assignment in both, import it in each edition before the operator removes `host.key`. Otherwise request a new secure delivery from the operator.

![Build and release paths for each extension](../media/extension-editions.png)

## macOS desktop test

After building both packages, run the following optional check on a Mac with Insiders installed. Set `REMOTE_AHP_INSIDERS_APP` to the absolute path of the Insiders `.app` if it is outside `/Applications`. The test opens a separate window and removes its own profile.

```sh
npm --prefix extensions/vscode run test:insiders
```

## Distribute an Insiders build

For an authorized release, tag the reviewed commit on `main` with `vscode-insiders-vX.Y.Z` matching the extension version. Pushing that tag runs the [Insiders workflow](../../../.github/workflows/insiders.yml), which checks the tested Insiders artifact and attaches only that VSIX to a GitHub prerelease. It has no Marketplace publishing step. A Marketplace pre-release still goes through Marketplace publishing and is unsuitable for this proposal.
