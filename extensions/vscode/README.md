# <img src="media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

**Connect VS Code Agents to a workspace on your own infrastructure.**

**[Watch the animated walkthrough](https://zetomatoz.github.io/remote-ahp/)** · Compare the two Azure Container Apps (ACA) modes, follow a Git request and see what happens when your laptop disconnects.

Ask an agent to run tests against a private service. The agent uses the checkout, tools and network access on the remote host. You review commands and see the results in VS Code.

The extension connects to an [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/) server over a secure WebSocket. It embeds the TypeScript bridge, so you can connect without SSH or a separately installed runtime.

[Try Sandboxes step by step](docs/sandboxes.md) · [Install from VSIX](docs/setup.md#install-from-vsix) · [Configure a host](#save-a-host) · [Troubleshooting](#troubleshooting)

**OpenShell is the default for new profiles in this build.** Run **Remote-AHP: Connect to OpenShell Sandbox**, sign in with Microsoft and confirm creation if needed. In Agents choose **Remote - AHP** and open `/sandbox/workspace`. Keep manual approvals on. Your platform team supplies [four settings](docs/setup.md#openshell) or a preconfigured extension. Copilot runs in the sandbox and the platform handles model credentials.

For ACA, choose [Managed Mode](docs/sandboxes.md#managed-mode) or [Direct Mode](docs/sandboxes.md#direct-mode). Existing Managed gateway profiles and saved workspaces remain supported. If you have the published 0.13.0 build, [install a build with OpenShell](docs/setup.md#install-from-vsix) to try the new command.

The extension passes a temporary local token to a separate Agents window through its settings file. Another application with access to that file could use the bridge until you disconnect.

![Connecting to an Agent Host and opening the Northwind workspace in VS Code Agents](media/connect.gif)

*Local demo.* Screenshots · [Command Palette](media/command.png) · [Host picker](media/host.png) · [Environment](media/environment.png) · [Workspace](media/workspace.png)

## Connect to your first host

Start with VS Code desktop 1.151 or later and a running Agent Host. The extension connects to an existing workspace. Your host provides the agent and model.

1. Open the Command Palette and run **Remote-AHP: Connect to Host...**
2. Select a saved host or enter a secure WebSocket URL such as `wss://agents.example.org/ahp`. If prompted, choose the authentication method your server expects and enter the credential in the password prompt.
3. In the new Agents window, select **Remote - AHP** in the environment picker, then choose a folder on the host. Check the model and permissions before sending a request.
4. Keep the original window open. When you're done, close Agents and run **Remote-AHP: Disconnect** in the original window.

**Why two windows?** The original window runs Remote AHP and maintains the connection. The [Agents window](docs/sandboxes.md#why-does-connect-open-another-window) uses a temporary profile to find that connection without changing your regular editor settings. Chat and approve commands there. Both windows use the same remote workspace.

## Save a host

Add an entry to your local **User Settings (JSON)**. This example prompts for a bearer token on first use and lets you decide whether to save it.

```json
{
  "remoteAhp.hosts": [
    { "target": "wss://agents.example.org/ahp", "auth": "bearer" }
  ]
}
```

Use `token` for an Agent Host connection token, `bearer` for an HTTP bearer or `none` for a server that requires neither. Use `wss://` for remote servers. Plain `ws://` is limited to loopback. Only connect to hosts you trust. Keep credentials out of URLs and settings.

## Use an Azure Container Apps sandbox

Run **Remote-AHP: Check Microsoft Sign-in for ACA** with the account authorized for the sandbox. If required, enter your organization’s [tenant and public client IDs](docs/setup.md#microsoft-sign-in). Leave `remoteAhp.executable` empty.

If your build includes **Remote-AHP: Use Azure CLI for ACA**, you can [select an existing Azure CLI session](docs/setup.md#azure-cli) instead. Each sandbox keeps its original sign-in method for reconnect and deletion.

**Managed Mode.** Set `remoteAhp.sandboxes.mode` to `managed`, [configure your gateway](docs/sandboxes.md#managed-mode) and run **Remote-AHP: Sandboxes... → Connect Managed Git...**. Authorize Azure DevOps as yourself. Choose **Create Managed Sandbox...**, review the plan and approve the initial clone. **Managed Git Access...** grants or revokes access for later pulls and pushes.

**Copilot CLI in Managed Mode.** Starting with 0.13.0, you can use Foundry with an [inference-enabled gateway](../../docs/managed-foundry.md). Your team can assign a managed identity or enable delegated access. Only the latter requires **[Connect Managed Foundry...](docs/sandboxes.md#optional-foundry-sign-in)** with your work account. Check the deployment and identity before creation. Any sandbox process can incur model charges attributed to you, even after Git access closes.

**Direct Mode.** In [Remote-AHP: Sandboxes...](docs/setup.md#sandboxes), choose **Use Direct Mode for This Setup...** if offered, or set `remoteAhp.sandboxes.mode` to `direct` if allowed. Use **Configure Sandbox Defaults...** to [set the group and optional Foundry identity once](docs/setup.md#sandbox-defaults). Azure supplies the region. Choose **Create Sandbox...** for the pinned base container. Review who can connect, which services the sandbox can call and when Azure will delete it. **Show details** includes the Azure IDs and upload list.

**Bring your project in Direct Mode.** Choose **Create from Git...** for [private Azure Repos](../../docs/workspace-profiles.md#private-azure-repos) or public GitHub. Paste the HTTPS URL to check out the reviewed revision in the sandbox. Your Azure DevOps token stays on your computer. Use **Create from Folder...** for local edits. Both discover the project's dev container. **Create from File...** accepts [remote-ahp.yaml](../../docs/workspace-profiles.md), a standalone image-based `devcontainer.json` or an older `sandbox.json`. The [.NET sample](../../demos/dotnet/) pairs a native ACA manifest with optional model settings. Review the commit or files, commands and network access before approving creation.

After setup, choose **Connect**. The extension saves the key directly in Secret Storage. Follow the [walkthrough](docs/sandboxes.md) to verify reconnect after reload and delete the sandbox. Disconnect leaves the workspace running.

### Use an assignment from your operator

For an Entra-protected ACA workspace use the assigned name, even when you know the WSS hostname. A direct URL has different authentication rules.

1. Select the authorized account as described above.
2. Run **Remote-AHP: Import ACA Workspace...**. Enter the full path to the trusted single-workspace `sessions.json` next to `host.key`. Leave Foundry blank unless the operator supplied an account for registration. Confirm the sandbox ID and choose **Import and save**.
3. Use **Connect to Host...** and select the imported name. Reconnect with the same command. Keep the map in place. The saved host key is in VS Code Secret Storage. The selected sign-in method supplies the bearer on each upgrade. The extension never switches methods automatically.
4. To remove the assignment, disconnect and run **Remote-AHP: Forget Saved Credential...**. This removes the saved key and import, even if the map has already been deleted.

For a multi-host map, [configure a name](docs/setup.md#user-settings), then use the password prompt and choose **Use once** or **Save in VS Code Secret Storage**. Private deployments also require the assigned DNS resolution and an approved route to TCP 443.

[Configure Azure access](https://github.com/zetomatoz/remote-ahp/blob/main/docs/connect.md#azure-sandbox)

## Troubleshooting

- **Microsoft sign-in fails with AADSTS65002?** Use [Azure CLI](docs/setup.md#azure-cli) if available and approved or ask about an organization-owned public client. [Tenant-wide consent cannot resolve this error](docs/setup.md#can-tenant-wide-consent-enable-the-built-in-vs-code-client).
- **Imported host fails?** Clear `remoteAhp.executable`, check the map is still present and ask the operator whether the key or destination changed.
- **Host missing from Agents?** Run **Remote-AHP: Show Connection Log**. A local listener can start before the remote connection succeeds.
- **Need to clean up?** Disconnect removes the generated settings. The temporary profile can retain chat history. Review local retention policies for temporary profiles.

The same desktop VSIX runs on macOS, Windows and Linux.

[Configuration guide](https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/docs/setup.md) · [Source](https://github.com/zetomatoz/remote-ahp) · [Report an issue](https://github.com/zetomatoz/remote-ahp/issues)
