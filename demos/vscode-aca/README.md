# VS Code with ACA Sandboxes and Foundry

The default demo provisions **public, Entra-protected** Azure Container Apps (ACA) ingress in East US 2. It uses managed identity to call a public Foundry endpoint. For a company policy requiring private endpoints, use the [private variant](private-networking/) on an approved network.

```mermaid
flowchart TB
    setup["TypeScript demo operator<br/>Azure CLI identity"] -->|Group and developer| lib["ACA provisioning library"]
    lib -->|Azure Sandboxes SDK| sandbox["Disposable sandbox"]
    lib -->|Verified assignment and separate key callback| setup
    setup -->|Write assignment and host.key| importKey["Import ACA Workspace"]
    importKey -->|Save host key| store["VS Code Secret Storage"]
    store --> bridge["VS Code extension<br/>TypeScript bridge"]
    ms["VS Code Microsoft sign-in<br/>or selected Azure CLI user"] -->|Ingress bearer| bridge
    bridge <-->|WSS with both credentials| port["ACA ingress"]
    port <-->|Authorized upgrade| sandbox
    sandbox -->|Managed identity on Responses route| foundry["Foundry"]
```

## Start from scratch

Use a development subscription. **This creates billable resources.** Run the operator steps on macOS or Linux with Node.js 24, npm and Azure CLI (`az`). Install the [desktop VSIX](../../extensions/vscode/docs/setup.md#install-from-vsix) in VS Code 1.151 or later. Leave `remoteAhp.executable` empty. If you already have a group and want a fresh workspace without the demo fixture, use [Sandboxes](../../extensions/vscode/docs/setup.md#sandboxes) directly.

Install the two operator dependencies from the repository root. Skip this step if you have already run `bash scripts/install.sh`.

```sh
npm --prefix packages/aca-provisioning ci --ignore-scripts
npm --prefix demos/vscode-aca ci --ignore-scripts
./demos/vscode-aca/run --help
```

1. In VS Code run **Remote-AHP: Use Azure CLI for ACA** to use the [signed-in CLI user](../../extensions/vscode/docs/setup.md#azure-cli) or **Remote-AHP: Check Microsoft Sign-in for ACA** for the [editor’s provider](../../extensions/vscode/docs/setup.md#microsoft-sign-in). Use the same authorized user and tenant as the operator. Resolve consent errors before creating resources.
2. In the operator terminal use `az account show` to confirm the active subscription and account. The operator must be the user who will connect. The port policy grants access to that user's object ID in the selected tenant.
3. Check permissions to create and remove a resource group, create a sandbox group, assign a managed identity, deploy Foundry, grant inference access, query the signed-in user and manage sandbox policies. The demo assigns **Container Apps SandboxGroup Data Owner** to the operator only on the new disposable group. It requests Global Standard capacity 60 for `gpt-5-nano` in East US 2.
4. From the repository root, run the launcher. Foundry deployment can take several minutes. Leave this terminal running.

```sh
./demos/vscode-aca/run
```

The [operator](src/demo.ts) supplies a subscription-bound `AzureCliCredential` for management. The [provisioning library](../../packages/aca-provisioning/) uses the [Azure Sandboxes SDK](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) to create the sandbox, install the pinned host, restrict egress and generate a random 32-byte key. It starts the host with `--connection-token-file` and reads back the protected port. Only then does the [operator](src/state.ts) write the matching `host.key` and `sessions.json`. The [workspace](../../packages/aca-provisioning/assets/setup.sh) lives inside the developer container. Everything in this sandbox is disposable.

## Import and reconnect

1. In the signed-in editor run **Remote-AHP: Import ACA Workspace...**. Paste the printed absolute path to `sessions.json`. Enter the printed Foundry account. Compare the sandbox ID with the launcher, then select **Import and save**. The extension reads the adjacent owner-only `host.key`.
2. Run **Remote-AHP: Connect to Host...** and choose **demo**. In the separate Agents window select **Remote - AHP**, then open `/workspace`. Trust only that disposable folder. Select Copilot, **ACA private nano**, **Folder** isolation and manual approvals. The model name is shared across both deployments. Worktree isolation tries to create `/workspace.worktrees`. The sandbox user can write inside `/workspace` but cannot create folders at the filesystem root.
3. Ask Copilot to run exactly `node anonymous-get.mjs` once with no edits or retries. Inspect the command, choose **Allow Once**, and check the result. **AnonymousGet** expects HTTP 401, receives HTTP 200 and exits with code 2. This deliberate failure is the expected result.
4. Press **Return once in the launcher** to delete the original local key. Leave the map in place. Close the Agents window, run **Remote-AHP: Disconnect** in the original window, then **Developer: Reload Window**.
5. Connect to **demo** again. Verify that no host key prompt appears. Resume the same remote conversation and ask for the previous result without using any tools. Check **Remote-AHP: Show Connection Log** for the saved key, selected provider and successful upstream connection events.
6. Close Agents, disconnect and run **Remote-AHP: Forget Saved Credential...** for **demo**. Press **Return again in the launcher**. Wait for the Foundry request count and `PASS disposable demo cleanup`. If you used a temporary Entra client, clear its preferences and arrange its removal separately.

The [live run](../../docs/validation.md#public-endpoints) verified the TypeScript provisioning library, packaged 0.5.0 extension, Node fixture and same-chat follow-up. It resumed after a management credential fix. Use `run down` for an interrupted demo before starting a new one.

## Recovery

Press Ctrl+C in the launcher to interrupt and clean up. The interactive phase has a 50-minute limit. The sandbox also requests automatic deletion after one hour. Neither safeguard replaces confirmed resource group cleanup. If the workstation restarts or teardown fails, select the original subscription and run

```sh
./demos/vscode-aca/run down
```

The launcher's owner-only state is under `~/.local/state/remote-ahp/vscode-aca/`. It retains recovery metadata until cleanup succeeds. It checks the run label, group ownership tag and inventory before deleting anything in Azure. Unexpected resources block group deletion. Inspect those resources with the operator before retrying. Disconnect and forget the assignment separately in VS Code. Closing a window alone leaves Azure resources running.
