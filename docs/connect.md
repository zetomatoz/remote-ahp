# Connect an AHP client

You need a running standalone Agent Host and its private ACA ingress
hostname, endpoint IPv4 address and connection token. Use a workstation identity
authorized by the sandbox port policy. For the VS Code trial, start with
a fresh, signed-out profile.

Using a prebuilt client? Follow the [Windows PowerShell](platforms.md#windows-vdi)
or [macOS and Linux](platforms.md#macos-and-linux) instructions.

## Native build

Install the .NET 10 SDK and the [Native AOT build prerequisites](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/).
On Apple Silicon, run from the repository root

```sh
dotnet publish src/RemoteAHP -c Release -r osx-arm64 -o dist/osx-arm64
dist/osx-arm64/remote-ahp --self-test
dotnet run --file tests/check.cs -- dist/osx-arm64/remote-ahp
```

The published executable includes its runtime. Build on each target OS
for its own CPU. The app uses .NET 10.0.16 for reproducibility. Revisit
the pin when upgrading. There is no package manager step for end users.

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
remote-ahp connect fix --vscode < "$HOME/.config/remote-ahp/fix.key"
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
dotnet run --file tests/check.cs -- dist/osx-arm64-broker/remote-ahp --broker
```

Broker availability depends on the OS and installed sign-in tools.
The offline suite checks configuration and local discovery. It does
not sign in to any account.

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
alias to reconnect. To connect directly, replace both session arguments
with `--host FQDN --ip PRIVATE_IPV4`.

The host token is read from redirected standard input once per launch.
Use a random 256-bit token encoded as hex. Keep its file private and
separate from the map. Rotate by restarting the client with a new token.

```sh
chmod 600 "$HOME/.config/remote-ahp/fix.key"
dist/osx-arm64/remote-ahp --session fix \
  --sessions-file "$HOME/.config/remote-ahp/sessions.json" < "$HOME/.config/remote-ahp/fix.key"
```

Leave the process running, launch the printed command in another terminal
and select the remote folder. Check the host, model and manual approval
setting before sending a prompt. Close the window and press Ctrl+C in the
client when finished. Remove the printed disposable profile after closing
VS Code. It can contain chat history and a temporary loopback credential.

## Foundry

On a fresh host add `--foundry-account ACCOUNT_NAME` before input
redirection. This registers **ACA private nano** for AHP 1.2.0 for the
lifetime of a dedicated connection. The trial assumes a deployment named
`gpt-5-nano` and a sandbox egress policy that supplies a managed identity
to the private Responses endpoint. The flag creates no Azure resources.

If a model source already exists the client refuses registration. Check
the existing configuration before connecting without this flag. For a
repeatable trial use a fresh sandbox. Do not clear a shared host.

## Troubleshooting

- **Endpoint failure** — verify private DNS returns only the approved
  address, the machine can reach TCP 443 and the Entra user is allowed.
- **Host refuses the connection** — check that the credential matches the
  running host and that ingress uses HTTP port 8080 in the trial.
- **Model unavailable** — check the AHP version, private Foundry DNS,
  identity roles and egress transform. A connected workspace alone
  does not establish inference access.
- **Automatic reconnects** — inspect the client status. Avoid publishing
  WebSocket request targets, VS Code profiles or Agent Host startup logs.

## Direct managed identity on an Azure VM

A privately routed Azure workstation can use the native client without
Azure CLI or a separately installed runtime. Assign a user-managed identity
to the VM and allow that principal on the sandbox ingress port. Supply
the identity's **client ID** to the executable.

```sh
remote-ahp --identity "$CLIENT_ID" --session fix \
  --sessions-file "$HOME/.config/remote-ahp/sessions.json" < "$HOME/.config/remote-ahp/fix.key"
```

`--identity` pins a user-assigned managed identity through the SDK and
disables fallback to a developer identity. Unset `AZURE_TOKEN_CREDENTIALS`
or select `ManagedIdentityCredential` or `prod` when using this flag.
For a system-assigned identity, pin `ManagedIdentityCredential` and omit
`--identity` and any user-assigned identity setting.
The explicit flag is incompatible with `--trial-aci`. Foundry continues
to use the sandbox's separate egress identity. Live VM sign-in still
needs validation.

## Other AHP clients

Choose exactly one output for `connect NAME`. Use `--vscode` for an
isolated editor profile. The original `--session` and `--host` forms
default to VS Code.

### Endpoint file

Use `--endpoint-file PATH` with a new path in a private directory outside
the checkout.

```sh
dist/osx-arm64/remote-ahp connect fix \
  --endpoint-file "$HOME/.config/remote-ahp/fix.local.json" < "$HOME/.config/remote-ahp/fix.key"
```

Read the JSON field `url` in your client and open it unchanged. It includes
a process-scoped loopback credential, for example
`ws://127.0.0.1:54321/?tkn=REDACTED`. Keep it out of logs and command
arguments. The client creates the file with mode `0600` on Unix or an explicit
current-user access rule on Windows. Use a private folder on a local file
system that supports these permissions. Delete the file after reading it.
The relay refuses to overwrite existing files.

### Private pipe

Launch `remote-ahp connect fix --stdio` as a child process with private
stdin and stdout pipes. Write the Agent Host token to stdin, then close
stdin. Read one JSON line from stdout with a timeout and watch for an
early exit. Do not wait for stdout to close. The line has the same shape
as the endpoint file.

```json
{"url":"ws://127.0.0.1:54321/?tkn=REDACTED"}
```

The client rejects an interactive stdout terminal. Disable output capture
in logs and drain stderr separately. Both discovery modes give access
to the bridge for its lifetime. Keep the URL private, connect over the
local WebSocket and stop the child when done. AHP messages travel over
that socket. The pipe only carries connection details.

The listener being ready does not confirm upstream connectivity. Your
client must negotiate a compatible AHP version with the remote host and
use JSON-RPC 2.0 text messages. The relay handles Azure authentication
and connects over WSS. It does not translate protocol versions.
