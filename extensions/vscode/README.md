# Remote - AHP

Open a remote Agent Host in a separate VS Code Agents window. Install the
VSIX for the machine running VS Code. It includes the native bridge and
requires no separate CLI installation, .NET runtime or PATH configuration.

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

For managed deployments, `remoteAhp.executable` can point to an absolute
path to an approved remote-ahp v0.2.0 or newer. Clear this setting to
return to the included version. The extension never searches PATH for
the bridge.

## Install from VSIX

Use **Extensions: Install from VSIX...** with the matching package.
A direct server needs its URL and any required credentials. Private
Azure connections still require network access and an Azure identity.

| Desktop | VSIX target |
| --- | --- |
| macOS on Apple Silicon | `darwin-arm64` |
| Windows x64 | `win32-x64` |
| Linux x64 (glibc) | `linux-x64` |
| Linux ARM64 (glibc) | `linux-arm64` |

## Build from source

Install Node.js 22 or newer, the .NET 10 SDK and the
[Native AOT build prerequisites](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/).
From `extensions/vscode`, run `npm ci --ignore-scripts`, `npm test` and
`npm run package` on the target platform. The last command publishes and
self-tests the native executable and writes a versioned VSIX to the
repository's `dist/` directory. CI extracts each package and runs the
startup test with an empty PATH.
