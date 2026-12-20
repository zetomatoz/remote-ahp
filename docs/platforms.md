# Desktop packages

Use the package for the machine running VS Code. If you open your work VDI
from a Mac, run both VS Code and Remote - AHP inside the VDI. The bridge
listens on that machine's loopback interface. Its DNS, private route and
Entra session determine whether the sandbox is reachable.

| Workstation | Package | Sign-in |
| --- | --- | --- |
| Apple Silicon Mac | `remote-ahp-osx-arm64.tar.gz` | Azure CLI or another [Azure credential](connect.md#azure-authentication) |
| Windows x64 VDI | `remote-ahp-win-x64.zip` or `remote-ahp-win-x64-portable.zip` | Azure CLI, PowerShell or another configured credential |
| Windows x64 VDI with broker | `remote-ahp-win-x64-portable-broker.zip` | OS broker or VS Code Azure Resources account |
| Linux x64 or ARM64 | `remote-ahp-linux-x64-portable.tar.gz` or `remote-ahp-linux-arm64-portable.tar.gz` | Same credential chain as macOS |

All packages include the .NET runtime. No SDK or compiler is needed to
run them. Portable builds are self-contained .NET publishes. NativeAOT
builds omit `-portable` from the filename. The Linux targets use glibc.
The [validation record](validation.md#platform-checks) lists what ran on
each system.

## Windows VDI

Use an approved local directory that only your account can write to.
The local builds are unsigned. Follow your organization's software
approval process if application control requires a signed package.
Keep the ZIP and matching `.sha256` together. Use a trusted source for
the expected hash. A matching checksum alone does not prove who built it.

If you downloaded the `remote-ahp-win-x64` artifact from GitHub Actions,
unzip the outer archive first. It contains three ZIPs and their checksums.
Open PowerShell in that directory. For NativeAOT, set `$name` to
`remote-ahp-win-x64`. For the broker, use `remote-ahp-win-x64-portable-broker`.
Extract your chosen package into a new folder.

```powershell
$name = 'remote-ahp-win-x64-portable'
$zip = ".\$name.zip"
$expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
    throw 'Package checksum mismatch'
}
Expand-Archive -LiteralPath $zip -DestinationPath ".\$name"
Set-Location -LiteralPath ".\$name"
.\remote-ahp.exe --self-test
```

The self-test stays on the machine. It uses synthetic credentials and
checks the file permissions, local WebSocket and JSON-RPC round trip.
The broker ZIP also contains `msalruntime.dll`. Leave it beside the executable.

For a live connection, get the [session map and host token](connect.md#session-map)
from your platform team. Keep the token in a user-restricted directory,
outside shared or synced folders. The following example assumes an
approved Azure CLI account signed in on this VDI.

```powershell
$env:AZURE_TOKEN_CREDENTIALS = 'AzureCliCredential'
$config = Join-Path $HOME '.config\remote-ahp'
Get-Content -LiteralPath (Join-Path $config 'fix.key') |
    .\remote-ahp.exe connect fix --vscode --sessions-file (Join-Path $config 'sessions.json')
```

Use a single line of ASCII text in `fix.key`. PowerShell pipes it to
stdin. Keep this window open and run the printed `code --agents` command
in a second PowerShell window on the same VDI. If Azure CLI is unavailable,
choose an [approved sign-in mechanism](connect.md#azure-authentication).
For an existing Azure PowerShell session, try `AzurePowerShellCredential`.
For the broker package, select `BrokerCredential` or `VisualStudioCodeCredential`
as appropriate for your environment.

If the local test passes but the remote host fails, check that the VDI
resolves the configured hostname to the expected private address and has
a route to TCP 443. The direct connection needs private network access.
Close the disposable editor window, stop the bridge and remove the printed
profile directory when finished.

## macOS and Linux

From the directory containing the archive and matching checksum, select
your package. On Linux, use `sha256sum -c` in place of `shasum -a 256 -c`.

```sh
name=remote-ahp-osx-arm64
shasum -a 256 -c "$name.tar.gz.sha256"
tar -xzf "$name.tar.gz"
"./$name/remote-ahp" --self-test
```

With an authorized [Azure identity and session map](connect.md#azure-authentication),
start the bridge in a terminal and follow the printed editor command.

```sh
"./$name/remote-ahp" connect fix --vscode < "$HOME/.config/remote-ahp/fix.key"
```

## Build and test

From the repository root, use PowerShell 7.4 or newer, the .NET 10 SDK
and the [NativeAOT toolchain](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/)
for the build host. A matching host runs the offline CLI checks against the
packaged executable before writing an archive under `dist/platforms/`.

```powershell
./scripts/package.ps1
```

To build for another OS from a Mac, use `-Portable`. Microsoft documents
the [NativeAOT cross-compilation limits](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/cross-compile).
A cross-publish skips execution. Test on the destination platform.

```powershell
./scripts/package.ps1 -Rid win-x64 -Portable
./scripts/package.ps1 -Rid win-x64 -Portable -Broker
./scripts/package.ps1 -Rid linux-x64 -Portable
./scripts/package.ps1 -Rid linux-arm64 -Portable
```

The [client workflow](../.github/workflows/clients.yml) runs NativeAOT
builds and offline tests on macOS ARM64, Windows x64 and both Linux
architectures. Its Windows job also tests both portable variants.
It needs no Azure credentials. The workflow stores short-lived build
artifacts. It does not sign binaries or create a public release.
