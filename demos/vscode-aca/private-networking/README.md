# Private networking with ACA, Foundry and an ACI relay

This advanced variant of the [default demo](../) uses private endpoints.

Run only in a dedicated East US 2 test environment. This exercise creates
billable Azure resources, uses a public ACI management connection and
consumes model tokens. The normal client needs no relay. Allow about
20 minutes for a test. Do not leave the test running unattended.

## Prerequisites

- On macOS, install .NET 10, Azure CLI with Bicep, the standalone ACA CLI,
  tar and VS Code with the Agents window. Sign in to Azure CLI and verify
  the active subscription. Build the separate demo executable as shown below.
- Use an existing private `acawss` foundation. The controller checks
  `acawss-network` and `acawss-sandbox` deployment outputs, the private
  Express environment, the sandbox group and the approved `acawss-pe`.
  The probe subnet must support ACI. The demo expects addresses in
  `10.203.0.0/16`.
- The Foundry account needs a private endpoint, linked private DNS,
  local authentication disabled and a deployment named `gpt-5-nano`.
  The account, customer VNet connection and user-assigned identity use
  the same name. The account and identity need the `acaTaskDemo` tag
  equal to that name. The identity needs inference access.
- The operator needs access to read the foundation, manage test sandboxes,
  set policies, join the probe subnet, manage temporary containers and
  deployments, and query the signed-in user's Entra object ID.
- The [templates](../../../infra/) describe network and model resources.
  They do not install the complete foundation, identity roles or VNet
  connection. The demo creates no new role assignments.

## Run

From the repository root in a POSIX shell, set the existing resource names.

```sh
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export RG='<resource group>'
export GROUP='<sandbox group>'
export FOUNDRY='<Foundry account>'
dotnet publish demos/shared/aca/Bridge -c Release -o dist/demo
cd demos/vscode-aca
dotnet run --file demo.cs -- check --private-networking
dotnet run --file demo.cs -- up --private-networking
```

Record the full `private-…` run ID and the absolute directory printed by
`up`. A successful setup leaves the demo running. The controller stages
the fixture, checks private Foundry DNS, limits ingress to the current
Entra user and starts a temporary ACI relay. The sandbox prebuilds the TUnit project
from [the shared fixture](../../shared/fixture/) and sets `REMOTE_AHP_DEMO=1` to enable its deliberate failure.
From the repository root, `bash tests/demo-fixture.sh` verifies the same
failure locally without Azure.

The file-based [entry point](../demo.cs) delegates provisioning, policy
and teardown to the [controller](../../shared/aca/Controller/). The [demo client](../../shared/aca/Bridge/)
reads `relay.id` beside the session map and uses the signed-in Azure CLI
identity for the private ingress checks. It shares the production
WebSocket forwarding code, but only this executable uses the ACI relay.

```sh
RUN='<run ID>'
D='<absolute directory printed by up>'
../../dist/demo/RemoteAHP.Demo connect demo --sessions-file "$D/sessions.json" \
  --foundry-account "$FOUNDRY" < "$D/host.key"
```

1. Expect 401, 401 and 403 for the three negative controls and successful
   AHP model registration. Keep the client running.
2. Run the printed VS Code command in another terminal. In the signed-out
   Agents window select **Remote - AHP**, open `/workspace` and verify that
   `AccessTests.cs`, `Sample.csproj` and `Directory.Packages.props` are present.
3. Select Copilot, **ACA private nano** and manual permissions. Ask it to
   run `dotnet run --no-build -- --treenode-filter '/*/*/*/AnonymousGet'` exactly once,
   without edits, retries or other tools. Ask for the test name, expected
   and actual HTTP status codes and exit code.
4. Inspect the exact command before choosing **Allow Once**. The expected
   result is a failed assertion in `AccessTests.AnonymousGet`, expected
   401, actual 200, exit 2. Verify the agent's answer.
5. Close the isolated editor and stop the demo client with Ctrl+C.
   From the same demo directory, collect evidence and then clean up,
   even if verification failed.

```sh
dotnet run --file demo.cs -- evidence "$RUN"
dotnet run --file demo.cs -- down "$RUN"
```

## Recovery

Always run `down` after interruption or a failed turn, including when
`up` did not finish. Use the same scope and run ID. The controller checks
the sandbox label, container tag and deployment parameter before removal.
Confirm the cleanup message. Remove the printed temporary VS Code profile
after the window closes. The demo directory can contain private network
metadata. Delete only that run's directory when no longer needed.

The relay sleeps for 30 minutes and the sandbox requests automatic
deletion after one hour. These timeouts do not replace teardown. Shared
networking, DNS, private endpoints and Foundry resources remain in place.

## Testing through the VS Code extension

After `up`, use this alternative to the terminal launch in step 1. Install
the [VSIX](../../../extensions/vscode/SETUP.md#install-from-vsix) in a clean local test profile.
Set `remoteAhp.executable` in that profile to the absolute path of the
demo executable built above. Replace the sample paths and account name
in **User Settings (JSON)**. Keep credentials out of settings.

To exercise a new bundled build from a privately routed workstation,
leave `remoteAhp.executable` empty. Keep the host entry below. The bundled
bridge connects via private DNS and TCP 443, bypassing the temporary relay
and its denial checks. The `up` command still creates the relay, so always
run `down` after the test.

```json
{
  "remoteAhp.executable": "/absolute/path/to/dist/demo/RemoteAHP.Demo",
  "remoteAhp.hosts": [{
    "target": "demo",
    "sessionsFile": "/demo/directory/sessions.json",
    "credentialFile": "/demo/directory/host.key",
    "foundryAccount": "exampleaccount"
  }]
}
```

Run **Remote-AHP: Connect to Host...** and select **demo**. The separate
client checks the three expected ingress denials before opening the
local listener. Check **Remote-AHP: Show Connection Log** for model
registration and upstream connection events. Keep this editor running.
In the new Agents window select **Remote - AHP** in the environment picker and follow
steps 2–4. Close Agents, run **Remote-AHP: Disconnect** in the original
window, then collect evidence and run `down` as in step 5. Remove both
temporary profiles after closing the test windows.
