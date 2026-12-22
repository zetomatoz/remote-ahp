# Remote - AHP configuration

[Connect to your first host](README.md#connect-to-your-first-host)

## Choose an edition

| | Marketplace | Insiders VSIX |
| --- | --- | --- |
| Extension ID | `zetomatoz.remote-ahp` | `zetomatoz.remote-ahp-insiders` |
| Command Palette | **Remote-AHP** | **Remote-AHP Insiders** |
| Settings | `remoteAhp.hosts` and `remoteAhp.executable` | `remoteAhpInsiders.hosts` and `remoteAhpInsiders.executable` |
| Connect and Disconnect | Original editor window | Insiders Agents window |
| Local token | Temporary profile file | In-memory registration, requires explicit opt-in |
| Updates | Marketplace or replace your local VSIX | Install a reviewed replacement VSIX |

Both extensions can be installed together. Choose the commands for the edition you intend to use. They have independent saved keys, imports and sign-in preferences. If you need the same ACA assignment in both, import it in each edition before the operator removes `host.key`. Otherwise request a new secure delivery from the operator.

## Insiders VSIX

The [Insiders edition](INSIDERS.md) is experimental. Microsoft [documents sharing proposed APIs through VSIX files](https://code.visualstudio.com/api/advanced-topics/using-proposed-api#sharing-extensions-using-the-proposed-api). An Insiders update may change the API. Confirm your organization permits both sideloading and the proposal.

1. Build both packages [from source](#build-from-source), download the `remote-ahp-vscode-insiders` artifact from a trusted [Desktop clients build](https://github.com/zetomatoz/remote-ahp/actions/workflows/clients.yml) or select the Insiders VSIX from a matching [GitHub prerelease](https://github.com/zetomatoz/remote-ahp/releases) when available. Extract any artifact ZIP.
2. Install in the default Insiders profile. Use **Extensions: Install from VSIX...** or run the first command below for a local build. Quit all Insiders windows before the second command.

   ```sh
   code-insiders --install-extension dist/remote-ahp-insiders-0.6.0.vsix
   code-insiders --agents --enable-proposed-api=zetomatoz.remote-ahp-insiders
   ```

3. For a persistent opt-in, use **Preferences: Configure Runtime Arguments** in Insiders. Add `"enable-proposed-api": ["zetomatoz.remote-ahp-insiders"]` to `argv.json` and restart. Only enable this extension ID. Remove the entry and restart to withdraw access.
4. In the [Agents window](https://code.visualstudio.com/docs/agents/run/agents-window-configuration#use-vs-code-extensions-in-the-agents-window), confirm **Remote - AHP Insiders** is enabled. Keep `chat.remoteAgentHostsEnabled` enabled. Use manual approvals with `chat.tools.terminal.enableAutoApprove` and `chat.tools.global.autoApprove` set to `false`. The extension checks the current profile without rewriting it.
5. For ACA, run **Remote-AHP Insiders: Check Microsoft Sign-in for ACA** in Agents. Use [Sandboxes](#sandboxes) for a fresh workspace or **Remote-AHP Insiders: Import ACA Workspace...** for a prepared assignment. For a direct host, skip this step.
6. Run **Remote-AHP Insiders: Connect to Host...** in Agents. Select the assignment or enter a trusted direct URL. Choose **Remote - AHP Insiders** in the environment picker. If automatic connection is disabled, connect the registered host in Agents. Run **Remote-AHP Insiders: Disconnect** in this window before reconnecting.

**If registration fails**, check the Insiders version, window, opt-in and **Remote-AHP Insiders: Show Connection Log**. The extension closes the bridge on registration failure. It never creates a profile as a fallback. Installing the Marketplace VSIX in Insiders still uses the file-based path. See [security tradeoffs](../../docs/architecture.md#choosing-a-mitigation) and [what was tested](../../docs/validation.md#insiders-vsix).

**For the optional Foundry demo**, the Marketplace launcher enables `chat.agentHost.byokModels.enabled` and `chat.agentHost.byokModels.directEndpoints.enabled` in its isolated profile. Insiders respects the existing profile. Review those experimental settings with the operator before testing model registration. They are unnecessary for the local connection test.

## Sandboxes

[Follow the manual walkthrough](SANDBOXES.md) to create one sandbox, verify two connections after a window reload and confirm cleanup.

The 0.6.0 VSIX includes the ACA adapter. Open **Remote-AHP: Sandboxes...** in your original editor window or **Remote-AHP Insiders: Sandboxes...** inside Agents. Each edition shows only the sandboxes recorded in its own local profile. Keep the executable override empty.

### Before creating a sandbox

Ask the platform team for an existing **East US 2** sandbox group, its resource ID and permission to read the group and manage its sandboxes. The team owns the group, networking, role assignments and any inference infrastructure. The extension creates one disposable sandbox. Group creation and role grants stay outside the editor.

Use [Check Microsoft Sign-in for ACA](#microsoft-sign-in) to set a tenant and approved public client ID if required. **The ingress permission alone is insufficient for setup.** The adapter asks the VS Code Microsoft provider for separate delegated access for the same account and tenant. It never runs Azure CLI.

| Request | Purpose |
| --- | --- |
| `https://auth.adcproxy.io/.default` | Check sign-in and authorize the remote WebSocket upgrade. |
| `https://graph.microsoft.com/User.Read` | Read the signed-in user's tenant-local object ID with [Microsoft Graph](https://learn.microsoft.com/en-us/graph/api/user-get). The port allows that user only. |
| `https://management.azure.com/.default` | Read the sandbox group's region, network configuration and linked managed identities. |
| `https://management.azuredevcompute.io/.default` | Use the [Azure Sandboxes SDK](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) to provision and remove a sandbox in that group. |

### Create and connect

1. Choose **Create Sandbox...** under **Sandboxes...**. Give the workspace a unique name. Enter the tenant GUID if needed, then paste the full group resource ID, for example `/subscriptions/<subscription-id>/resourceGroups/<group>/providers/Microsoft.App/sandboxGroups/<name>`.
2. The adapter checks the group. A private group requires the approved private ingress IPv4 address and existing VNet connection name. The workstation needs matching DNS and a route to TCP 443. An unlinked public group requires **Create with public ingress**. Both routes use Entra authentication on port 8080. Ambiguous configurations stop setup.
3. Without a model, runtime egress is denied. If the group has user-assigned identities, you can choose one with inference rights and supply an existing Foundry account with a `gpt-5-nano` deployment. Private Foundry also requires its approved private IPv4 address. The adapter configures the Responses route and requests model registration at connection time. It does not deploy a model or send a test prompt.
4. Review the **billable** plan, including the account, tenant, object ID and exposure. On approval the adapter installs Agent Host in a fresh sandbox and verifies the effective port policy. It stores the key directly in Secret Storage and the assignment in extension state. There is no local key file to import.
5. Choose **Connect** or select the name later in **Connect to Host...**. In Agents choose the Remote AHP environment and open `/workspace`. Use manual approvals. Provisioning confirms host readiness and port policy. A successful upstream connection and a working model turn are separate checks.

### Reconnect, recover and delete

The saved connection stays bound to its original Microsoft account, tenant, application and destination. Reconnecting uses the saved host key and ingress sign-in. Clearing sign-in preferences changes the defaults for new workspaces. It leaves existing sandbox ownership records intact.

**Disconnect** stops the bridge. It leaves the remote workspace running. Export your work before deletion. The sandbox requests suspension after 15 minutes idle and deletion one hour after creation. A suspended or expired workspace may no longer be reachable. Connect never recreates a sandbox.

After disconnecting, open **Sandboxes...**, select the name and confirm **Delete Sandbox...**. The adapter checks the recorded creation label and the sandbox ID when known. It removes only the matching sandbox. **Forget Saved Credential...** removes local key access while keeping the recovery record. Use **Delete Sandbox...** for a record marked **Cleanup required**, including after interrupted setup or automatic expiry. Keep the original profile until removal is confirmed.

## Microsoft sign-in

Run **Remote-AHP: Check Microsoft Sign-in for ACA** before provisioning billable resources. Leave the tenant blank to use the provider default. Enter a tenant GUID to choose its directory. The next prompt accepts an approved **public client ID** or a blank value for VS Code's default client. Only the two IDs are saved as preferences after a successful check. **Remote-AHP: Clear ACA Sign-in Preferences** removes those choices without signing out of Microsoft. Reconnect to apply a change.

The check verifies that VS Code can obtain a token. It cannot prove network reachability, port authorization, or a matching host key. Those require a real WebSocket upgrade.

### When a tenant requires its own application

[Microsoft documents AADSTS65002](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes) as a missing preauthorization between Microsoft applications. The default client encountered this during our live test. The operator supplied a single-tenant public application for the VS Code Microsoft authentication provider. The extension does not create apps or grant permissions.

| Registration field | Desktop flow tested on macOS |
| --- | --- |
| Supported accounts | Single tenant, in the sandbox directory |
| Platform and redirect | Mobile and desktop applications, `http://localhost` for the local browser callback |
| Delegated permission | Azure Dev Compute Proxy · `AzureDevCompute.Proxy.ReadWrite.All` |
| Resource application ID | `9f34678b-7f96-4c6d-ac69-b06b1255b61e` (Microsoft resource, **never** enter it as your client ID) |
| Secret | None. The editor uses a public-client sign-in flow. |

An administrator may need to provision the Microsoft resource service principal first. Apply the organization's own consent policy. The test used individual consent and no tenant-wide grant. Provide the developer with the directory ID and **their approved application's** client ID. The temporary test registration was removed.

The [Microsoft provider's tenant and client hints](https://github.com/microsoft/vscode/issues/115626) are provider-specific. Other broker and remote flows can need different redirect URIs. Verify those on your target platform. The extension runs in the local desktop extension host.

## User settings

Use only trusted destinations. Use WSS outside loopback. Set `auth` to `none`, `token` or `bearer` for a direct host. For Azure, configure the [session map and sign-in](https://github.com/zetomatoz/remote-ahp/blob/main/docs/connect.md). Azure hosts may specify a custom `sessionsFile` or optional `foundryAccount`. The integrated bridge requests a Microsoft session through VS Code for `https://auth.adcproxy.io/.default`. Select the account authorized for the sandbox port. The extension requests a current token silently for that account on each upgrade. If the session is unavailable, reconnect and sign in. It never falls back to Azure CLI. Tenant consent and Conditional Access can still prevent this flow. Direct URLs skip Microsoft authentication.

For the separate host credential, choose **Use once** or **Save in VS Code Secret Storage**. Saved keys are scoped to the resolved sandbox ID, hostname and private IP, or the direct URL and auth mode. Use **Remote-AHP: Forget Saved Credential...** before switching assignments or rotating a key. Disconnect separately to end an active session.

To skip the password prompt, use an absolute `credentialFile` path to a private single-line file. Never paste a secret into settings or a URL.

```json
{
  "remoteAhp.hosts": [
    { "target": "fix" },
    { "target": "wss://agents.example.org/ahp", "auth": "bearer" }
  ]
}
```

For managed deployments, `remoteAhp.executable` can point to an absolute path to a compatible CLI supporting private `--stdio` discovery. Clear this setting to return to integrated sign-in. The override uses its own Azure credential provider and a file or prompt for its host key. The extension never searches PATH for the bridge. Imported workspaces require the integrated path.

## Install from VSIX

For a local build, run `code --install-extension dist/remote-ahp-0.6.0.vsix --force` from the repository root after [building](#build-from-source). Reload existing editor windows.

For a CI artifact, verify that the build includes this version.

1. Open the latest successful [Desktop clients build on main](https://github.com/zetomatoz/remote-ahp/actions/workflows/clients.yml?query=branch%3Amain).
2. Under **Artifacts**, download the universal `remote-ahp-vscode` archive. Sign in to GitHub if the download links are unavailable.
3. Extract the ZIP. In the VS Code Command Palette, run **Extensions: Install from VSIX...** and select the extracted `.vsix` file.

A direct server needs its URL and any required credentials. Private Azure connections also require network access and an Azure identity.

## Build from source

Use Node.js 24 for development. From the repository root run

```sh
npm --prefix packages/remote-ahp ci --ignore-scripts
npm --prefix packages/remote-ahp test
npm --prefix packages/aca-provisioning ci --ignore-scripts
npm --prefix extensions/vscode ci --ignore-scripts
npm --prefix extensions/vscode test
npm --prefix extensions/vscode run package
npm --prefix extensions/vscode run test:vsix
```

The build creates `dist/remote-ahp-0.6.0.vsix` and `dist/remote-ahp-insiders-0.6.0.vsix`. Each includes the bridge, one edition's entry point, the lazy ACA adapter and its bootstrap assets. CI checks the manifests and runs both extracted packages with a simulated editor, simulated Azure endpoints and real loopback sockets. See the [optional desktop test](../../docs/validation.md#insiders-vsix) for the actual Agents client.

## Distribute an Insiders build

For an authorized release, tag the reviewed commit on `main` with `vscode-insiders-vX.Y.Z` matching the extension version. Pushing that tag runs the [Insiders workflow](../../.github/workflows/insiders.yml), which checks the tested Insiders artifact and attaches only that VSIX to a GitHub prerelease. It has no Marketplace publishing step. A Marketplace pre-release still goes through Marketplace publishing and is unsuitable for this proposal.

## Publish a Marketplace release

The [VS Code Marketplace workflow](https://github.com/zetomatoz/remote-ahp/actions/workflows/marketplace.yml) publishes stable extension releases from `vscode-vX.Y.Z` tags. It accepts only the verified `remote-ahp-vscode` artifact and rejects proposed API declarations or an Insiders bundle. Ordinary pushes, pull requests and CLI tags do not publish.

1. Run `npm version patch --no-git-tag-version` in `extensions/vscode` (or choose the intended minor or major version). Commit both package files and merge the release changes into `main`.
2. From the repository root, tag the reviewed commit on `main`. Pushing this tag publishes the universal VSIX after the tests pass.

   ```sh
   git switch main
   git pull --ff-only
   version=$(node -p "require('./extensions/vscode/package.json').version")
   git tag "vscode-v$version"
   git push origin "refs/tags/vscode-v$version"
   ```

3. Check the workflow and the [Marketplace publisher dashboard](https://marketplace.visualstudio.com/manage/publishers/zetomatoz).


### Test without publishing

Choose **Run workflow** on `main` in **Actions → VS Code Marketplace**. This builds and tests all four targets, checks the universal VSIX manifest and exchanges a GitHub OIDC token for a short-lived Marketplace credential. Manual runs never upload an extension.

Only the final job requests an identity token. The [trusted publishing policy](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing) under publisher `zetomatoz` must match repository `zetomatoz/remote-ahp`, workflow `marketplace.yml` and GitHub environment `marketplace`. The environment allows the `main` branch and `vscode-v*` tags. No PAT is needed.
