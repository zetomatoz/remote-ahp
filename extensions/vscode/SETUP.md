# Remote - AHP configuration

[Connect to your first host](README.md#connect-to-your-first-host)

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

1. Open the latest successful [Desktop clients build on main](https://github.com/zetomatoz/remote-ahp/actions/workflows/clients.yml?query=branch%3Amain).
2. Under **Artifacts**, download the archive for your desktop from the table below.
   Sign in to GitHub if the download links are unavailable.
3. Extract the ZIP. In the VS Code Command Palette, run **Extensions: Install from VSIX...**
   and select the extracted `.vsix` file.

A direct server needs its URL and any required credentials. Private
Azure connections also require network access and an Azure identity.

| Desktop | GitHub Actions artifact | VSIX target |
| --- | --- | --- |
| macOS on Apple Silicon | `remote-ahp-vscode-osx-arm64` | `darwin-arm64` |
| Windows x64 | `remote-ahp-vscode-win-x64` | `win32-x64` |
| Linux x64 (glibc) | `remote-ahp-vscode-linux-x64` | `linux-x64` |
| Linux ARM64 (glibc) | `remote-ahp-vscode-linux-arm64` | `linux-arm64` |

## Build from source

Install Node.js 22 or newer, the .NET 10 SDK and the
[Native AOT build prerequisites](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/).
From `extensions/vscode`, run `npm ci --ignore-scripts`, `npm test` and
`npm run package` on the target platform. The last command publishes and
self-tests the native executable and writes a versioned VSIX to the
repository's `dist/` directory. CI extracts each package and runs the
startup test with an empty PATH.
