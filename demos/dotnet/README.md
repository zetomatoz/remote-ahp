# Hello from an ACA dev container

This demo runs a real .NET 10 program in a disposable Azure Container Apps sandbox. A small scripted AHP client makes the edit so the test needs no model or Git credentials. Git records both commits inside the sandbox. Nothing is pushed. The launcher deletes the sandbox after checking reconnect. Add [one optional live prompt](#send-a-prompt-to-foundry) to check Copilot CLI inference over the same connection.

## Try it in VS Code

1. [Select Direct Mode](../../extensions/vscode/docs/sandboxes.md#direct-mode) and follow the [group and sign-in steps](../../extensions/vscode/docs/sandboxes.md#1-get-the-group-id). With no mode or gateway configured, choose **Use Direct Mode for This Setup...** when offered. In Insiders, use the same choices in the Agents window.
2. Run **Remote-AHP: Sandboxes... → Create from Folder...** and select the `demos/dotnet` directory. **Create from File...** with [remote-ahp.yaml](remote-ahp.yaml) produces the same plan. Choose a name such as `hello-dotnet`. With 0.8.0, select [sandbox.json](sandbox.json) in an East US 2 group. Choosing the [dev container alone](.devcontainer/devcontainer.json) gives you the toolchain without project files or package access.
3. Choose **No model registration** for a connection check. To work with Copilot CLI, select an existing Foundry identity and account with the deployment in the profile. Review the setup command, the four files and public NuGet access. Approval creates a **billable** sandbox.
4. Choose **Connect** and open `/workspace` in Agents using **Folder** isolation. You are inside `ahp-workspace`. You do not need to reopen the folder in another container.
5. With a working model, try “Run `dotnet run --no-restore`, change the greeting to Hello from ACA, run it again and commit only the project files locally. Do not push.” Review each proposed operation. A terminal in the container can also run these commands.
6. Disconnect, reconnect by name and reopen `/workspace`. Check `git log -1 --oneline` and the greeting. The host key should come from Secret Storage. [Delete the sandbox](../../extensions/vscode/docs/sandboxes.md#6-remove-the-test-sandbox) when done. Export anything you need first.

### Use Git without uploading local edits

Choose **Create from File...** and select [remote-ahp.git.yaml](remote-ahp.git.yaml). It resolves the published `vscode-v0.8.0` tag of this repository, uses the same [native ACA manifest](remote-ahp.sandbox.yaml) and [AI preferences](remote-ahp.ai.yaml), and discovers the container under `demos/dotnet` at that revision. Check the URL, commit, setup command and zero local uploads before approving. Git fetches the full revision inside the sandbox. Open `/workspace/demos/dotnet` for this variant, including on reconnect. Git read access stays scoped to the repository. This sample grants no push rights.

The local variant uses [.remote-ahpignore](.remote-ahpignore) to select only the app, its Git ignore rules and its container definition. The [development container](.devcontainer/devcontainer.json) sets the package source and runs restore. The native manifest permits HTTPS GET and HEAD to `api.nuget.org`. See [project configuration](../../docs/workspace-profiles.md) to adapt either variant.

### Use a private Azure Repos copy

With the 0.10.0 build, use **Create from Git...** and the HTTPS URL if the .NET sample is at the root of your Azure Repos repository. For a monorepo, copy [remote-ahp.git.yaml](remote-ahp.git.yaml) beside the two YAML sidecars. Replace `source.git` with your organization's clone URL, set `ref` to your branch and adjust `subdirectory`. Select that file and review **Read repository** followed by the billable plan. Open the indicated folder on both connections. The [one-time private checkout](../../docs/workspace-profiles.md#private-azure-repos) leaves the developer credential on the workstation. Restore in this sample still uses public NuGet.

## Repeat the scripted test

Use Node 24, npm, Bash, Azure CLI and an existing **public** sandbox group with Entra-protected ports. Select the matching Azure CLI user and subscription. The launcher reads the group region and checks group access. It never creates a group or grants roles.

```sh
export ACA_GROUP_ID='/subscriptions/<subscription>/resourceGroups/<resource-group>/providers/Microsoft.App/sandboxGroups/<group>'
./demos/dotnet/run
```

Each run creates **one billable sandbox**. The launcher installs missing local dependencies, builds the shared libraries and runs [check.mts](check.mts). It uses Azure CLI for the signed-in user and tokens, and the Azure SDK for sandbox operations. It does not launch the VS Code UI or change your installed extension.

| Check | What it verifies |
| --- | --- |
| Provision | [remote-ahp.yaml](remote-ahp.yaml) selects the local sample. The [native ACA manifest](remote-ahp.sandbox.yaml) requests `azure-dev`, 2 vCPUs, 4 GiB and public NuGet reads. The discovered container runs restore as `acadev`. |
| Restore and build | `postCreateCommand` restores Newtonsoft.Json. The SDK prints the original greeting from [Program.cs](Program.cs). There is no `~/host.key`, `~/host.log` or mounted Docker socket. |
| Reject a wrong key | Even with a valid Entra bearer, an incorrect sandbox key gets HTTP 403. |
| Edit | The TypeScript bridge opens a real WSS connection. AHP initializes, reads `Program.cs` and writes the new greeting. |
| Commit | The test runs the changed program and commits it in `/workspace` as `Remote AHP Agent`. The SDK runs those shell commands. Git must report a clean working tree. |
| Reconnect | A new bridge with the same in-memory host key reads the updated file over AHP. The Git commit ID must match. |
| Cleanup | The provisioner verifies the ownership label and ID and confirms the sandbox is gone. Your group and other sandboxes remain. |

Set both `ACA_FOUNDRY_ACCOUNT` and `ACA_FOUNDRY_IDENTITY` (name or resource ID of an attached identity) to include Foundry model registration on each connection. Registration verifies the model definition. It does not run inference. Use `./demos/dotnet/run --default` to check a fresh default container without a profile, project upload or package access.

### Send a prompt to Foundry

Use an existing group with a managed identity that can call the specified Foundry account and a Responses deployment matching `model` in [remote-ahp.ai.yaml](remote-ahp.ai.yaml).

```sh
export ACA_FOUNDRY_ACCOUNT='<account-name>'
export ACA_FOUNDRY_IDENTITY='<attached-identity-name>'
./demos/dotnet/run --prompt
```

The [AHP test client](prompt.mts) creates a Copilot CLI session using the registered model. It asks for a fresh code, checks the exact reply and fails on tool calls. It also checks that ACA recorded new POST traffic to the Foundry Responses endpoint. A single turn can make multiple requests. After reconnect the test reads the original chat and checks the reply again without sending a second prompt. An unavailable model, rejected request or missing reply fails the run. No tool request is approved.

**Recovery.** If the process is interrupted, keep `tests/results/dotnet/sandbox.json` and run `./demos/dotnet/run down` with the original group, account and subscription. This file contains ownership metadata only. The launcher refuses to overwrite an existing recovery record. Azure is also asked to delete the sandbox after one hour.

See [workspace profiles](../../docs/workspace-profiles.md) for custom disks, Git identities and private feed options.
