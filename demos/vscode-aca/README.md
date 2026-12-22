# VS Code with ACA Sandboxes and Foundry

The default demo connects directly to public ACA and Foundry endpoints.
The workstation opens WSS to ACA. The agent calls Foundry from the sandbox.
There is no ACI relay, private endpoint or customer VNet connection.

**[Verified end to end](../../docs/validation.md#public-endpoints)** on macOS.
With manual permissions, Copilot CLI ran `AnonymousGet` once and reported
the deliberate failure correctly. The test expected HTTP 401, received
200 and exited with code 2.

For a private environment, use the [private networking demo](private-networking/).

## Prerequisites

Use a dedicated East US 2 sandbox group with no linked environment and
a Foundry account with public network access enabled. The group uses the
default `*.eastus2.adcproxy.io` ingress domain. Keep local key authentication disabled on Foundry.
Use a deployment named `gpt-5-nano` and a user-assigned identity named
after the account. Assign it to the sandbox group and grant it
`Cognitive Services OpenAI User` on the dedicated Foundry account.
Set the `acaTaskDemo` tag on the account and identity to the account name.
The controller expects all three resources in the same resource group.
It does not provision this foundation or change roles.

Install .NET 10, Azure CLI, the standalone ACA CLI and VS Code with Agents
on macOS. Sign in to Azure CLI as a developer with permission to inspect
the resources and signed-in user, create and remove sandboxes, manage port
access, stage files, set egress policies and read decisions.

The [port policy](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth)
restricts access to the signed-in user's tenant and object ID. The Agent Host
also requires a per-run token. After workspace setup, the controller replaces
bootstrap permissions with a single Foundry Responses POST rule that supplies
the managed identity. Only run this in a dedicated environment. Sandbox usage
and inference incur charges.

## Run

From the repository root, set the names of your existing resources.

```sh
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export RG='<resource group>'
export GROUP='<sandbox group>'
export FOUNDRY='<Foundry account>'
dotnet publish demos/shared/aca/Bridge -c Release -o dist/demo
cd demos/vscode-aca
dotnet run --file demo.cs -- check
dotnet run --file demo.cs -- up
```

Record the full `public-…` run ID as soon as it appears. Use the directory
printed by `up`. Keep the host key and session files out of source control.

```sh
RUN='<public-…>'
D='<absolute directory printed by up>'
../../dist/demo/RemoteAHP.Demo connect demo --sessions-file "$D/sessions.json" \
  --foundry-account "$FOUNDRY" < "$D/host.key"
```

The demo bridge checks for 401 with missing and invalid Entra credentials
and 403 without a host token. It then registers the model and prints a
VS Code command. The public session uses an explicit `"network":"public"`
marker. The packaged client's named ACA route still requires a private IP.

1. Keep the bridge running and execute its VS Code command in another terminal.
   Choose **Remote - AHP**, open `/workspace` and select Copilot with manual
   permissions. The existing model display name is **ACA private nano** on
   both routes.
2. Ask the agent to run `dotnet run --no-build -- --treenode-filter '/*/*/*/AnonymousGet'`
   once, with no edits or retries. Inspect the command and choose **Allow Once**.
   Verify that the agent reports expected HTTP 401, actual 200 and exit code 2.
3. Close the isolated editor and stop the bridge with Ctrl+C.

## Evidence and cleanup

From the same directory and Azure scope, collect evidence and **always run
down**, including after a failed setup or interrupted turn.

```sh
dotnet run --file demo.cs -- evidence "$RUN"
dotnet run --file demo.cs -- down "$RUN"
```

Evidence counts allowed requests. Verify the identity separately in
[Foundry logs](../../infra/attribution.kql). Confirm cleanup succeeded,
then remove the temporary editor profile and run directory. The sandbox
requests automatic deletion after one hour. Shared resources remain.

For a local check without Azure, run `bash tests/demo-fixture.sh` from the
repository root. It verifies the deliberate failure in a temporary workspace.
