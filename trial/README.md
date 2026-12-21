# Desktop test with private Foundry

Run only in a dedicated East US 2 test environment. This exercise creates
billable Azure resources, uses a public ACI management connection and
consumes model tokens. The normal client needs no relay. Allow about
20 minutes for a test. Do not leave the test running unattended.

## Prerequisites

- On macOS, install .NET 10, Azure CLI with Bicep, the standalone ACA CLI,
  tar and VS Code with the Agents window. Sign in to Azure CLI and verify
  the active subscription. Build the [native client](../docs/connect.md#native-build).
- Use an existing private `acawss` foundation. The controller checks
  `acawss-network` and `acawss-sandbox` deployment outputs, the private
  Express environment, the sandbox group and the approved `acawss-pe`.
  The probe subnet must support ACI. The trial expects addresses in
  `10.203.0.0/16`.
- The Foundry account needs a private endpoint, linked private DNS,
  local authentication disabled and a deployment named `gpt-5-nano`.
  The account, customer VNet connection and user-assigned identity use
  the same name. The account and identity need the `acaTaskTrial` tag
  equal to that name. The identity needs inference access.
- The operator needs access to read the foundation, manage test sandboxes,
  set policies, join the probe subnet, manage temporary containers and
  deployments, and query the signed-in user's Entra object ID.
- The [templates](../infra/) describe network and model resources.
  They do not install the complete foundation, identity roles or VNet
  connection. The trial creates no new role assignments.

## Run

From the repository root in a POSIX shell, set the existing resource names.

```sh
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export RG='<resource group>'
export GROUP='<sandbox group>'
export FOUNDRY='<Foundry account>'
cd trial
dotnet run --file trial.cs -- check
dotnet run --file trial.cs -- up
```

Record the 12-character run ID and the absolute directory printed by
`up`. A successful setup leaves the trial running. The controller stages
the fixture, checks private Foundry DNS, limits ingress to the current
Entra user and starts a temporary ACI relay. The sample xUnit project
under `fixture/` is the remote workload. The controller and relay are
file-based C# apps. The client builds from `src/RemoteAHP/`.
Pin the CLI credential to match the user selected during setup.

```sh
RUN='<run ID>'
D='<absolute directory printed by up>'
AZURE_TOKEN_CREDENTIALS=AzureCliCredential ../dist/osx-arm64/remote-ahp --session trial --sessions-file "$D/sessions.json" \
  --foundry-account "$FOUNDRY" --trial-aci "$(cat "$D/relay.id")" \
  --verify-ingress < "$D/host.key"
```

1. Expect 401, 401 and 403 for the three negative controls and successful
   AHP model registration. Keep the client running.
2. Run the printed VS Code command in another terminal. In the signed-out
   Agents window select **Remote - AHP**, open `/workspace` and verify that
   `AccessTests.cs` and `Sample.csproj` are present.
3. Select Copilot, **ACA private nano** and manual permissions. Ask it to
   run `dotnet test --no-restore --filter AnonymousGet` exactly once,
   without edits, retries or other tools. Ask for the test name, expected
   and actual HTTP status codes and exit code.
4. Inspect the exact command before choosing **Allow Once**. The expected
   result is a failed assertion in `AccessTests.AnonymousGet`, expected
   401, actual 200, exit 1. Verify the agent's answer.
5. Close the isolated editor and stop the native client with Ctrl+C.
   From the same trial directory, collect evidence and then clean up,
   even if verification failed.

```sh
dotnet run --file trial.cs -- evidence "$RUN"
dotnet run --file trial.cs -- down "$RUN"
```

## Recovery

Always run `down` after interruption or a failed turn, including when
`up` did not finish. Use the same scope and run ID. The controller checks
the sandbox label, container tag and deployment parameter before removal.
Confirm the cleanup message. Remove the printed temporary VS Code profile
after the window closes. The trial directory can contain private network
metadata. Delete only that run's directory when no longer needed.

The relay sleeps for 30 minutes and the sandbox requests automatic
deletion after one hour. These timeouts do not replace teardown. Shared
networking, DNS, private endpoints and Foundry resources remain in place.

## Testing through the VS Code extension

After `up`, use this alternative to the terminal launch in step 1. Install
the [VSIX](../extensions/vscode/SETUP.md#install-from-vsix) in a clean local test profile.
Leave `remoteAhp.executable` empty to test the bundled bridge.
In that profile's User settings replace the example paths with absolute
paths, the account with the existing Foundry name and the relay value
with the contents of `relay.id`. Keep the credential itself out of settings.

```json
{
  "remoteAhp.hosts": [{
    "target": "trial",
    "sessionsFile": "/trial/directory/sessions.json",
    "credentialFile": "/trial/directory/host.key",
    "foundryAccount": "exampleaccount",
    "trialAci": "<trial ACI resource ID>"
  }]
}
```

Run **Remote-AHP: Connect to Host...** and select **trial**. The trial
flag pins Azure CLI authentication and checks the ingress denials.
Check **Remote-AHP: Show Connection Log** for ingress, model registration
and upstream connection events. Keep this editor running. In the new
Agents window select **Remote - AHP** in the environment picker and follow
steps 2–4. Close Agents, run **Remote-AHP: Disconnect** in the original
window, then collect evidence and run `down` as in step 5. Remove both
temporary profiles after closing the test windows.
