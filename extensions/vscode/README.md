# <img src="media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

**Connect VS Code Agents to a workspace on your own infrastructure.**

Ask an agent to run tests against a private service. The agent uses the checkout, tools and network access on the remote host. You review commands and see the results in VS Code.

The extension connects to an [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/) server over a secure WebSocket. It embeds the TypeScript bridge, so you can connect without SSH or a separately installed runtime.

[Try Sandboxes step by step](SANDBOXES.md) · [Install from VSIX](SETUP.md#install-from-vsix) · [Compare editions](#one-codebase-two-editions) · [Configure a host](#save-a-host) · [Troubleshooting](#troubleshooting)

This Marketplace edition passes a temporary local token to a separate Agents window through its settings file. Another application with access to that file could use the bridge until you disconnect. The [experimental Insiders VSIX](SETUP.md#insiders-vsix) registers the token in memory with an explicit API opt-in. Installing this Marketplace edition in Insiders keeps the file-based behavior.

![Connecting to an Agent Host and opening the Northwind workspace in VS Code Agents](media/connect.gif)

*Local demo.* Screenshots · [Command Palette](media/command.png) · [Host picker](media/host.png) · [Environment](media/environment.png) · [Workspace](media/workspace.png)

## Connect to your first host

Start with VS Code desktop 1.151 or later and a running Agent Host. The extension connects to an existing workspace. Your host provides the agent and model.

1. Open the Command Palette and run **Remote-AHP: Connect to Host...**
2. Select a saved host or enter a secure WebSocket URL such as `wss://agents.example.org/ahp`. If prompted, choose the authentication method your server expects and enter the credential in the password prompt.
3. In the new Agents window, select **Remote - AHP** in the environment picker, then choose a folder on the host. Check the model and permissions before sending a request.
4. Keep the original window open. When you're done, close Agents and run **Remote-AHP: Disconnect** in the original window.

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

## Use an Azure sandbox

**Create your own workspace** with [Remote-AHP: Sandboxes...](SETUP.md#sandboxes) in an approved East US 2 group. Review the billable plan and choose **Connect**. The extension saves the key directly in Secret Storage. Follow the [walkthrough](SANDBOXES.md) to verify reconnect after reload and delete the sandbox. Disconnect leaves the workspace running.

### Use an assignment from your operator

For an Entra-protected ACA workspace use the assigned name, even when you know the WSS hostname. A direct URL has different authentication rules.

1. Run **Remote-AHP: Check Microsoft Sign-in for ACA**. If required, enter your organization's [tenant and public client IDs](SETUP.md#microsoft-sign-in). Choose the account authorized for the sandbox port.
2. Run **Remote-AHP: Import ACA Workspace...**. Enter the full path to the trusted single-workspace `sessions.json` next to `host.key`. Leave Foundry blank unless the operator supplied an account for registration. Confirm the sandbox ID and choose **Import and save**.
3. Use **Connect to Host...** and select the imported name. Reconnect with the same command. Keep the map in place. The saved host key is in VS Code Secret Storage. The separate Microsoft session supplies the bearer on each upgrade. The integrated path never falls back to Azure CLI.
4. To remove the assignment, disconnect and run **Remote-AHP: Forget Saved Credential...**. This removes the saved key and import, even if the map has already been deleted.

For a multi-host map, [configure a name](SETUP.md#user-settings), then use the password prompt and choose **Use once** or **Save in VS Code Secret Storage**. Private deployments also require the assigned DNS resolution and an approved route to TCP 443.

[Configure Azure access](https://github.com/zetomatoz/remote-ahp/blob/main/docs/connect.md#azure-sandbox) · [Live reconnect evidence](https://github.com/zetomatoz/remote-ahp/blob/main/docs/validation.md#public-endpoints)

## One codebase, two editions

Both extensions share the TypeScript client, bridge, Microsoft sign-in and Sandboxes commands. One [build](SETUP.md#build-from-source) produces two VSIX packages. Each uses a different entry point to give VS Code Agents the local connection token.

![The shared TypeScript project builds extension.ts for the Marketplace and insiders.ts for a GitHub prerelease. Each entry point becomes a separate VSIX.](media/extension-editions.png)

- **[Marketplace](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)** opens a separate Agents window with a temporary profile. Run **Remote-AHP** commands in the original editor window.
- **[Insiders](https://github.com/zetomatoz/remote-ahp/releases?q=insiders)** registers the connection in memory in the Agents window. Install the Insiders VSIX, [enable the proposed API](SETUP.md#insiders-vsix) and run **Remote-AHP Insiders** commands there.

The editions keep separate saved credentials and sandbox records. Use the same edition and profile to reconnect. [See how the build and release workflows select each package](https://github.com/zetomatoz/remote-ahp/blob/main/docs/architecture.md#how-one-codebase-produces-two-extensions).

## Troubleshooting

- **Microsoft sign-in fails with AADSTS65002?** Ask your operator for the [approved application ID](SETUP.md#microsoft-sign-in). Check the tenant too.
- **Imported host fails?** Clear `remoteAhp.executable`, check the map is still present and ask the operator whether the key or destination changed.
- **Host missing from Agents?** Run **Remote-AHP: Show Connection Log**. A local listener can start before the remote connection succeeds.
- **Need to clean up?** Disconnect removes the generated settings. The temporary profile can retain chat history. Review local retention policies for temporary profiles.

The same desktop VSIX runs on macOS, Windows and Linux.

[Configuration guide](https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/SETUP.md) · [Source](https://github.com/zetomatoz/remote-ahp) · [Report an issue](https://github.com/zetomatoz/remote-ahp/issues)
