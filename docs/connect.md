# Connect an AHP client

An IDE, CLI or custom application can use the same native bridge. Your
client needs to open a local WebSocket, negotiate a compatible version of
the [Agent Host Protocol](https://microsoft.github.io/agent-host-protocol/specification/overview.html)
with the server and handle sessions, tool approvals and results.

## Before you connect

For VS Code, install the [Remote - AHP extension](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)
for your desktop and run **Remote-AHP: Connect to Host...**. The extension
includes its own native bridge. You can skip the standalone installation.

For other clients or terminal use, [download v0.2.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.2.0)
or [build the bridge](#native-build) and put it on your PATH.
The v0.1.0 packages predate direct URLs and need an explicit output flag.
Run the bridge on the same machine as the client.

### Azure sandbox

Use a workspace name to select private Azure Container Apps (ACA) ingress.
The [verified public demo](validation.md#public-endpoints) uses a
[separate executable](../demos/vscode-aca/).

Get the hostname, private IPv4 address and Agent Host token from your
platform team. Verify private DNS, routing and [Azure access](#azure-authentication).
Configure a [session map](#session-map) and run the default VS Code integration.

```sh
remote-ahp connect fix < "$HOME/.config/remote-ahp/fix.key"
```

The examples assume a configured model. See [Foundry](#foundry) for the
optional Azure setup.

### Direct server

Use a trusted AHP WebSocket endpoint, including its path and optional port.
No Azure credential, sandbox configuration or model registration is used.
The server must accept JSON-RPC 2.0 text messages and share an AHP version
with the client. Servers that only speak another transport need an adapter.

```sh
# No connection credential
remote-ahp connect wss://agents.example.org/ahp

# Standalone Agent Host with a connection token
remote-ahp connect ws://127.0.0.1:8080 --auth token < host.key

# Server that accepts an HTTP bearer
remote-ahp connect wss://agents.example.org/ahp --auth bearer < access.token
```

`--auth none` is the direct default. For `token` or `bearer`, provide one
line of printable ASCII without spaces on stdin and close it. The bridge
sends either a URL-encoded `tkn` parameter or an Authorization header.
Protect token files and server logs. Restart the bridge to rotate a
direct credential. URLs with credentials, query strings or fragments are
rejected. Use WSS except on loopback. Cleartext `localhost` is pinned to
127.0.0.1. Azure flags cannot be combined with a direct URL.

<a id="other-ahp-clients"></a>

## Client integration

For either destination, omit the output flag for VS Code or pick one
output explicitly. The bridge generates a separate, temporary
credential for the local WebSocket. Keep the full local URL private.

- Use a [private pipe](#private-pipe) when your client launches the bridge.
- Use an [endpoint file](#endpoint-file) when you start the bridge separately.
- Use the [VS Code adapter](#vs-code-agents) to create an isolated profile.

A local URL means the listener is ready. The bridge opens the upstream
connection when a client connects. Verify that AHP initialization succeeds
before starting a session. The bridge forwards JSON-RPC 2.0 text messages
and does not translate between AHP versions.

### Private pipe

Launch `remote-ahp connect fix --stdio` as a child process with private
stdin and stdout pipes. Write the Agent Host token to stdin, then close
stdin. Read one JSON line from stdout with a timeout and watch for an
early exit. Do not wait for stdout to close. The line has the same shape
as the endpoint file.

```json
{"url":"ws://127.0.0.1:54321/?tkn=REDACTED"}
```

The bridge rejects an interactive stdout terminal. Disable output capture
in logs and drain stderr separately. Both discovery modes give access
to the bridge for its lifetime. Keep the URL private, connect over the
local WebSocket and stop the child when done. AHP messages travel over
that socket. The pipe only carries connection details.

### Endpoint file

Use `--endpoint-file PATH` with a new path in a private directory outside
the checkout. With `remote-ahp` on your PATH, run the following command
on macOS or Linux. For PowerShell, see the [Windows example](platforms.md#windows-vdi).

```sh
remote-ahp connect fix \
  --endpoint-file "$HOME/.config/remote-ahp/fix.local.json" < "$HOME/.config/remote-ahp/fix.key"
```

Read the JSON field `url` in your client and open it unchanged. It includes
a process-scoped loopback credential, for example
`ws://127.0.0.1:54321/?tkn=REDACTED`. Keep it out of logs and command
arguments. The bridge creates the file with mode `0600` on Unix or an explicit
current-user access rule on Windows. Use a private folder on a local file
system that supports these permissions. Delete the file after reading it.
The relay refuses to overwrite existing files.

### VS Code Agents

The [desktop extension](../extensions/vscode/README.md) starts the bridge
over a private pipe and opens an isolated Agents window. In the environment
picker choose **Remote - AHP** before selecting the remote folder. Use
**Remote-AHP: Disconnect** in the original editor to stop the bridge.

#### Manual launch

This optional adapter creates a disposable profile. With `remote-ahp` on
your PATH, start the bridge from a shell on macOS or Linux.

```sh
remote-ahp connect fix --vscode < "$HOME/.config/remote-ahp/fix.key"
```

In Windows PowerShell, run the following from the extracted directory.

```powershell
Get-Content -LiteralPath "$HOME/.config/remote-ahp/fix.key" |
    .\remote-ahp.exe connect fix --vscode
```

Run the printed `code --agents` command in another terminal. Select
**Remote - AHP**, open `/workspace` and verify the host, model and tool
approval settings. Close the window and stop the bridge with Ctrl+C when
finished. Remove the disposable profile. It can contain chat history and
the temporary local credential.

The legacy ACA forms `--session` and `--host` also default to this adapter.

## Session map

Save the following structure in `~/.config/remote-ahp/sessions.json` or specify `--sessions-file PATH`. Replace all example
values with the operator's verified assignment. Use the actual port
hostname from ACA. Never infer it from the sandbox ID.

```json
{
  "fix": {
    "sandbox_id": "aaaaaaaa-1111-4111-8111-111111111111",
    "host": "sandbox--8080.env.eastus2.azurecontainerapps.io",
    "ip": "10.203.1.4"
  }
}
```

`fix` is an arbitrary task alias. Its `fix.key` file contains the separate
Agent Host connection token. Keep Azure credentials out of both files.
Each entry requires a distinct GUID and host. Tasks may share an endpoint
IP. A map selects a destination and does not reserve a sandbox. Reuse the
alias to reconnect. To supply a destination directly,
replace `connect fix` with `--host FQDN --ip PRIVATE_IPV4` and specify
the output mode. The [same ACA restrictions](architecture.md#supported-destinations)
apply to both forms.

The host token is read from redirected standard input once per launch.
Use a random 256-bit token encoded as hex. Keep its file private and
separate from the map. Rotate by restarting the client with a new token.

```sh
chmod 600 "$HOME/.config/remote-ahp/fix.key"
```

Choose an [integration](#client-integration) and keep the bridge running
for the duration of the session.

## Azure authentication

The client uses [DefaultAzureCredential](https://learn.microsoft.com/en-us/dotnet/azure/sdk/authentication/credential-chains)
for the workstation connection. The SDK can use environment credentials,
workload identity, managed identity or a signed-in developer tool. Each
new WebSocket handshake requests an access token from the same credential
instance. The SDK manages token caching and refresh.

For a reproducible first connection, sign in with `az login` and pin the
CLI identity in the shell that starts the client.

```sh
export AZURE_TOKEN_CREDENTIALS=AzureCliCredential
```

Unset `AZURE_TOKEN_CREDENTIALS` to restore the default chain. On shared
machines and in automation, pin the intended identity. Use a trusted PATH
when relying on developer tools. Credentials obtained by the SDK still
need permission to reach the sandbox port.

| Sign-in source | Value of `AZURE_TOKEN_CREDENTIALS` |
| --- | --- |
| Environment variables for a service principal | `EnvironmentCredential` |
| Federated workload | `WorkloadIdentityCredential` |
| Azure managed identity | `ManagedIdentityCredential` |
| Visual Studio | `VisualStudioCredential` |
| Azure CLI, Azure Developer CLI or PowerShell | `AzureCliCredential`, `AzureDeveloperCliCredential` or `AzurePowerShellCredential` |
| Interactive browser, by explicit request | `InteractiveBrowserCredential` |
| VS Code Azure Resources extension or OS broker | `VisualStudioCodeCredential` or `BrokerCredential` with the broker build |

### Optional broker build

The standard executable works with VS Code Agents. To sign in through
VS Code itself or an OS broker, publish with Azure.Identity.Broker.
Keep the platform's MSAL native library alongside the executable.
Check `remote-ahp --help` for the build variant.

```sh
dotnet publish src/RemoteAHP -c Release -r osx-arm64 -p:EnableAzureBroker=true -o dist/osx-arm64-broker
REMOTE_AHP_BROKER=1 REMOTE_AHP_EXE="$PWD/dist/osx-arm64-broker/remote-ahp" \
  dotnet test --project tests/RemoteAHP.IntegrationTests
```

Broker availability depends on the OS and installed sign-in tools.
The offline suite checks configuration and local discovery. It does
not sign in to any account.

## Direct managed identity on an Azure VM

A privately routed Azure workstation can use the native client without
Azure CLI or a separately installed runtime. Assign a user-managed identity
to the VM and allow that principal on the sandbox ingress port. Supply
the identity's **client ID** to the executable.

```sh
remote-ahp connect fix --identity "$CLIENT_ID" \
  --endpoint-file "$HOME/.config/remote-ahp/fix.local.json" < "$HOME/.config/remote-ahp/fix.key"
```

`--identity` pins a user-assigned managed identity through the SDK and
disables fallback to a developer identity. Unset `AZURE_TOKEN_CREDENTIALS`
or select `ManagedIdentityCredential` or `prod` when using this flag.
For a system-assigned identity, pin `ManagedIdentityCredential` and omit
`--identity` and any user-assigned identity setting.
Foundry continues to use the sandbox's separate egress identity. Live VM sign-in still
needs validation.

## Foundry

On a fresh host add `--foundry-account ACCOUNT_NAME` before input
redirection. This registers **ACA private nano** for AHP 1.2.0 for the
lifetime of a dedicated connection. The demo assumes a deployment named
`gpt-5-nano` and a sandbox egress policy that supplies a managed identity
to the Foundry Responses endpoint. The flag creates no Azure resources.

If a model source already exists the client refuses registration. Check
the existing configuration before connecting without this flag. For a
repeatable demo use a fresh sandbox. Do not clear a shared host.

## Native build

Install the .NET 10 SDK and the [Native AOT build prerequisites](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/).
On Apple Silicon, run from the repository root

```sh
dotnet publish src/RemoteAHP -c Release -r osx-arm64 -o dist/osx-arm64
dotnet test --project tests/RemoteAHP.UnitTests
REMOTE_AHP_EXE="$PWD/dist/osx-arm64/remote-ahp" \
  dotnet test --project tests/RemoteAHP.IntegrationTests
```

The external [bridge checks](../tests/RemoteAHP.IntegrationTests/Bridge/) use synthetic credentials and
exercise the built executable over loopback. [CLI checks](../tests/RemoteAHP.IntegrationTests/Cli/CliTests.cs)
cover argument parsing, session maps and authentication selection. Neither
suite needs Azure access. The tests run outside the production executable.

The published executable includes its runtime. Build on each target OS
for its own CPU. The app uses .NET 10.0.16 for reproducibility. Revisit
the pin when upgrading. There is no package manager step for end users.

### Reviewing dependencies

[Directory.Packages.props](../Directory.Packages.props) lists the direct NuGet
versions for all projects and the runtime version for self-contained
builds. Change versions there. Each project references only the packages it
uses. The optional Azure broker stays out of the default build.

For a single report including the broker and transitive packages, run this
from the repository root in a POSIX shell. Omit `EnableAzureBroker=true`
to inspect the default build.

```sh
mkdir -p dist
EnableAzureBroker=true dotnet package list --project RemoteAHP.slnx --include-transitive --format json > dist/packages.json
```

## Troubleshooting

- **Endpoint failure** — verify private DNS returns only the approved
  address, the machine can reach TCP 443 and the Entra user is allowed.
- **Host refuses the connection** — check that the credential matches the
  running host and that ingress uses HTTP port 8080 in the demo.
- **Model unavailable** — check the AHP version, private Foundry DNS,
  identity roles and egress transform. A connected workspace alone
  does not establish inference access.
- **Automatic reconnects** — inspect the client status. Avoid publishing
  WebSocket request targets, VS Code profiles or Agent Host startup logs.
