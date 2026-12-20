# Connect VS Code Agents

You need a running standalone Agent Host and its private ACA ingress
hostname, endpoint IPv4 address and connection token. Sign in to Azure CLI
as the user approved by the sandbox port policy, or use a [VM identity](#direct-managed-identity-on-an-azure-vm). Use a trusted PATH.
Start with a fresh, signed-out VS Code profile for the experiment.

## Native build

Install the .NET 10 SDK and the [Native AOT build prerequisites](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/).
On Apple Silicon, run from the repository root

```sh
dotnet publish aca-tunnel.cs -r osx-arm64 -o dist/osx-arm64
dist/osx-arm64/aca-tunnel --self-test
dotnet run --file tests/check.cs -- dist/osx-arm64/aca-tunnel
```

The published executable includes its runtime. Build on each target OS
for its own CPU. The app uses .NET 10.0.16 for reproducibility. Revisit
the pin when upgrading. There is no package manager step for end users.
The default desktop path invokes the external `az` executable for Entra sign-in.

## Session map

Save the following structure outside the checkout. Replace all example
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

Each entry requires a distinct GUID and host. Tasks may share an endpoint
IP. A map selects a destination and does not reserve a sandbox. Reuse the
alias to reconnect. To connect directly, replace both session arguments
with `--host FQDN --ip PRIVATE_IPV4`.

The host token is read from redirected standard input once per launch.
Use a random 256-bit token encoded as hex. Keep its file private and
separate from the map. Rotate by restarting the client with a new token.

```sh
chmod 600 "$HOME/.config/aca/fix.key"
dist/osx-arm64/aca-tunnel --session fix \
  --sessions-file "$HOME/.config/aca/sessions.json" < "$HOME/.config/aca/fix.key"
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
aca-tunnel --identity "$CLIENT_ID" --session fix \
  --sessions-file "$HOME/.config/aca/sessions.json" < "$HOME/.config/aca/fix.key"
```

The client calls the [Azure VM metadata identity endpoint](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/how-to-use-vm-token)
directly for an ingress token. This option cannot be combined with
`--trial-aci`. It affects workstation authentication only. The separate
Foundry identity belongs to the remote sandbox. Argument validation was
tested locally. An Azure VM sign-in has not yet been tested.
