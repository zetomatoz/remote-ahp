# <img src="media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

**Connect VS Code Agents to a workspace on your own infrastructure.**

Ask an agent to run tests against a private service. The agent uses the
checkout, tools and network access on the remote host. You review commands
and see the results in VS Code.

The extension connects to an [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/)
server over a secure WebSocket. It includes the native bridge, so you
don't need SSH, a separate CLI or a .NET installation.

[Install from VSIX](SETUP.md#install-from-vsix) · [Configure a host](#save-a-host) · [Troubleshooting](#troubleshooting)

![Connecting to an Agent Host and opening the Northwind workspace in VS Code Agents](media/connect.gif)

*Local demo.* Screenshots · [Command Palette](media/command.png) · [Host picker](media/host.png) · [Environment](media/environment.png) · [Workspace](media/workspace.png)

## Connect to your first host

Start with VS Code desktop 1.151 or later and a running Agent Host.
The extension connects to an existing workspace. Your host provides the
agent and model.

1. Open the Command Palette and run **Remote-AHP: Connect to Host...**
2. Select a saved host or enter a secure WebSocket URL such as
   `wss://agents.example.org/ahp`. If prompted, choose the authentication
   method your server expects and enter the credential in the password prompt.
3. In the new Agents window, select **Remote - AHP** in the environment
   picker, then choose a folder on the host. Check the model and permissions
   before sending a request.
4. Keep the original window open. When you're done, close Agents and run
   **Remote-AHP: Disconnect** in the original window.

## Save a host

Add an entry to your local **User Settings (JSON)**. This example prompts
for a bearer token each time you connect.

```json
{
  "remoteAhp.hosts": [
    { "target": "wss://agents.example.org/ahp", "auth": "bearer" }
  ]
}
```

Use `token` for an Agent Host connection token, `bearer` for an HTTP bearer
or `none` for a server that requires neither. Use `wss://` for remote
servers. Plain `ws://` is limited to loopback. Only connect to hosts you
trust. Keep credentials out of URLs and settings.

## Use a private Azure sandbox

If your team runs Agent Hosts in Azure Container Apps, enter a session
alias such as `northwind-dev` instead of a URL. You'll need a session map,
network access to the private endpoint, an authorized Azure identity and
the host token. The host can use a private Microsoft Foundry deployment.

[Configure Azure access](https://github.com/zetomatoz/remote-ahp/blob/main/docs/connect.md#azure-sandbox) · [See the tested setup](https://github.com/zetomatoz/remote-ahp/blob/main/docs/validation.md#live-private-aca-and-foundry-trial)

## Troubleshooting

- **Host missing from Agents?** Run **Remote-AHP: Show Connection Log**.
  A local listener can start before the remote connection succeeds.
- **Need to clean up?** Disconnect removes the generated settings. The
  temporary profile can retain chat history. After closing Agents, you
  can delete the profile directory identified in the log.

Available for Apple Silicon Macs, Windows x64 and Linux x64 or ARM64
with glibc.

[Configuration guide](https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/SETUP.md) · [Source](https://github.com/zetomatoz/remote-ahp) · [Report an issue](https://github.com/zetomatoz/remote-ahp/issues)
