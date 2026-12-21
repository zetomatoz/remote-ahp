# Remote - AHP

Open a remote Agent Host in a separate VS Code Agents window. The extension
runs the [remote-ahp CLI](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.2.0)
on your desktop. Install the CLI first. Put it on a trusted PATH or set
`remoteAhp.executable` to its absolute path in local User settings.

1. In a trusted desktop window run **Remote-AHP: Connect to Host...**.
2. Choose a configured host or enter an Azure session alias or WebSocket
   URL. Enter credentials only in the password prompt.
3. In the Agents window select **Remote - AHP**, a remote workspace,
   a model and manual permissions. Verify the host before approving tools.
4. Keep the original window open. Close the Agents window when done,
   then click **Remote - AHP** in the original status bar to disconnect.

Use **Remote-AHP: Show Connection Log** for startup and WebSocket events.
Local readiness does not guarantee AHP initialization. Disconnect stops
the bridge and removes the generated settings. Delete the disposable
profile listed in the log after closing Agents. It can contain chat history.

## User settings

Use only trusted destinations. Use WSS outside loopback. Set `auth` to
`none`, `token` or `bearer` for a direct host. For Azure, configure the
[session map and sign-in](https://github.com/zetomatoz/remote-ahp/blob/main/docs/connect.md).
Azure hosts may specify a custom `sessionsFile` or optional `foundryAccount`.
To skip the password prompt, use an absolute `credentialFile` path to a
private single-line file. Never paste a secret into settings or a URL.

```json
{
  "remoteAhp.hosts": [
    { "target": "fix" },
    { "target": "wss://agents.example.org/ahp", "auth": "bearer" }
  ]
}
```

## Build from source

From `extensions/vscode`, use Node.js 22 or newer and run `npm ci`,
`npm test`, then `npm run package`. Install `dist/remote-ahp.vsix`
from the repository root with **Extensions: Install from VSIX...**.
The native executable is distributed separately.
