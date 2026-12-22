# Remote - AHP Insiders

This experimental VSIX runs the bridge inside the **VS Code Insiders Agents window**. It passes the temporary local token to VS Code in memory. It never creates the Marketplace edition's temporary settings file. Microsoft can change or remove the [proposed API](https://code.visualstudio.com/api/advanced-topics/using-proposed-api#sharing-extensions-using-the-proposed-api).

[Try Sandboxes step by step](SANDBOXES.md) · [Insiders setup](SETUP.md#insiders-vsix)

## Install and connect

1. Install the Insiders VSIX in the default VS Code Insiders profile. Quit all Insiders windows. Start `code-insiders --agents --enable-proposed-api=zetomatoz.remote-ahp-insiders`. Installing the VSIX alone does not enable the proposal.
2. Check that the extension is enabled in Agents. Use manual tool approvals. Disable terminal and global auto-approval in the Insiders profile. Keep remote Agent Hosts enabled.
3. For Azure, run **Remote-AHP Insiders: Check Microsoft Sign-in for ACA** in Agents. [Remote-AHP Insiders: Sandboxes...](SETUP.md#sandboxes) creates a billable workspace in an approved group and saves the key in Secret Storage. For a prepared workspace, run **Remote-AHP Insiders: Import ACA Workspace...** and verify its ID. Credentials, saved workspaces and sign-in preferences are separate from the Marketplace edition. For a direct host, skip this step.
4. In **Agents**, run **Remote-AHP Insiders: Connect to Host...**. Enter a trusted WebSocket URL without credentials or select a configured host. Choose **Remote - AHP Insiders** in the environment picker.
5. Run **Remote-AHP Insiders: Disconnect** in the same window to unregister the host and stop the bridge. Repeat step 4 to reconnect. Imported assignments need the original map. Sandboxes created in Agents need no local key or map files. Use **Sandboxes...** to delete an owned workspace separately.

Use `remoteAhpInsiders.hosts` for saved destinations. Leave `remoteAhpInsiders.executable` empty for integrated Microsoft sign-in. A missing proposal or a failed registration stops the connection. There is no automatic switch to file-based registration.

[Setup and troubleshooting](SETUP.md#insiders-vsix) · [Security boundaries](https://github.com/zetomatoz/remote-ahp/blob/main/docs/architecture.md#local-token-security)
