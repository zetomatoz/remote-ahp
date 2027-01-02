# Remote - AHP configuration

[OpenShell](#openshell) · [Connect to your first host](../README.md#connect-to-your-first-host) · [Sandbox walkthrough](sandboxes.md) · [User settings](#user-settings) · [Install from VSIX](#install-from-vsix)

```mermaid
flowchart TB
    choose{"What do you have?"}
    choose -->|OpenShell · default| shell["Microsoft sign-in and personal sandbox"]
    shell --> agents
    choose -->|Agent Host URL| direct["Connect to Host"]
    choose -->|ACA assignment| sign["Sign in and import the workspace"]
    choose -->|ACA Managed gateway| managed["Managed · authorize Git and review the platform plan"]
    managed -->|Approve creation| saved["Saved workspace"]
    choose -->|Your own ACA group| create["Direct · choose a project and review the plan"]
    create -->|Approve creation| saved
    sign --> saved
    saved --> direct
    direct --> agents["Open the remote folder in Agents"]
```

For a direct URL, skip Azure setup. For ACA, choose [Microsoft sign-in](#microsoft-sign-in) or [Azure CLI](#azure-cli), then [import your assignment](../README.md#use-an-assignment-from-your-operator) or [create a sandbox](#sandboxes).

**Microsoft sign-in is the default.** The optional **Use Azure CLI for ACA** command requires the 0.7.0 build or later. Check the [Marketplace listing](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) for the published version and the [changelog](changelog.md) for release details.

## OpenShell

Use a build that includes **Connect to OpenShell Sandbox**. OpenShell is the default for new profiles in this source tree. Version 0.13.0 on the Marketplace defaults to ACA Managed Mode.

If your platform team supplied a preconfigured VSIX, skip the settings step. Otherwise, confirm the gateway hostname and the three Microsoft Entra IDs with the team. This gateway receives the developer access token and sees the agent conversation. In **Preferences: Open User Settings (JSON)** replace all four example values. For Insiders use `remoteAhpInsiders.openShell`.

```json
{
  "remoteAhp.openShell": {
    "host": "gateway.example.org",
    "tenant": "aaaaaaaa-1111-4111-8111-111111111111",
    "clientId": "bbbbbbbb-2222-4222-8222-222222222222",
    "apiId": "cccccccc-3333-4333-8333-333333333333"
  }
}
```

1. Run **Remote-AHP: Connect to OpenShell Sandbox**. In Insiders, run **Remote-AHP Insiders: Connect to OpenShell Sandbox** in the [Agents window](insiders.md#install-and-connect).
2. Sign in with the Microsoft account authorized by the operator. When prompted, review the billable creation. The editor checks the assignment before it asks to create a new one.
3. Choose **Remote - AHP** in Agents, open `/sandbox/workspace` and choose the model your team deployed. Keep manual tool approvals enabled. In the standard edition keep the original editor window open.
4. Use **Disconnect** in that window, then repeat the command with the same account to return. Disconnect leaves the workspace running. Ask the operator about retention, usage and removal.

The extension uses the approved public client (`clientId`) to request `api://<apiId>/Sandbox.Use` in the specified tenant. The platform checks the developer role. The editor asks for a fresh token for the same account at each connection. ACA sign-in preferences, CLI overrides and workspace files cannot choose this route. A different tenant, app or host requires a new connection. Remove workspace overrides or conflicting local settings before trying again.

The [OpenShell operator guide](../../../infra/openshell/README.md) covers the Azure deployment. The provisioner renews a shared Foundry credential outside the guest. Copilot sends usage traces through the OpenShell supervisor. Your platform team can match those traces to the sandbox owner through creation events.

## Microsoft sign-in

Run **Remote-AHP: Check Microsoft Sign-in for ACA** to verify and select VS Code’s built-in Microsoft Authentication provider. Skip this command when using Azure CLI. Leave the tenant blank to use the provider default. Enter a tenant GUID to choose its directory. The next prompt accepts an approved **public client ID** or a blank value for VS Code's default client. Only the two IDs are saved as preferences after a successful check. **Remote-AHP: Clear ACA Sign-in Preferences** removes those choices without signing out of Microsoft. Reconnect to apply a change.

The check verifies that VS Code can obtain a token. It cannot prove network reachability, port authorization, or a matching host key. Those require a real WebSocket upgrade.

## Sandboxes

Open **Remote-AHP: Sandboxes...** in the original editor window. Keep `remoteAhp.executable` empty and use the same profile for setup, reconnect and removal.

For [OpenShell](#openshell) select **Connect to OpenShell Sandbox**. For **ACA Managed Mode** set `remoteAhp.sandboxes.mode` to `managed`. Follow the [gateway setup and sign-in guide](sandboxes.md#managed-mode). With Azure, the editor requests the provisioning API's `Sandbox.Use` scope and ACA ingress access. APIM Credential Manager handles Azure DevOps consent separately. The platform grants the developer access to the gateway and keeps group management permissions on its side.

**Managed inference.** Starting with 0.13.0, both editions use the [platform’s Foundry configuration](../../../docs/managed-foundry.md). A managed identity requires no extra sign-in. For delegated access, [connect Foundry separately](sandboxes.md#optional-foundry-sign-in) even if you use Azure CLI. Keep the provisioning API ID in `sandboxes.managed.applicationId`. The gateway supplies the separate Foundry application ID. Project files and Direct Mode defaults cannot override these choices.

**Direct Mode requires an explicit choice.** For your own group, set `remoteAhp.sandboxes.mode` to `direct`. With no mode or gateway configured, you may instead choose **Use Direct Mode for This Setup...** once. Setting `remoteAhp.sandboxes.allowDirect` to `false` disables both paths for new workspaces in this editor profile. Enforce isolation through Azure role assignments on the shared group. See [mode selection and migration](sandboxes.md#how-the-mode-is-selected) for 0.11.x, Insiders and gateway failures.

The remaining sandbox instructions cover **Direct Mode**.

### Before creating a sandbox

Ask the platform team for an existing sandbox group, its resource ID and permission to read the group and manage its sandboxes. The team owns the group, region, networking, role assignments and any inference infrastructure. The extension creates one disposable sandbox. Azure supplies the region and the adapter checks the management endpoint. Version 0.8.0 requires East US 2.

Choose [Azure CLI](#azure-cli) to use your existing `az login` without registering an app, or [VS Code Microsoft sign-in](#microsoft-sign-in) to use the editor’s provider. **Setup needs more permissions than reconnect.** Both methods request separate access tokens for the same user in the sandbox tenant. The table shows the Microsoft sign-in scopes. Azure CLI requests the corresponding resource for each service.

| Request | Purpose |
| --- | --- |
| `https://auth.adcproxy.io/.default` | Check sign-in and authorize the remote WebSocket upgrade. |
| `https://graph.microsoft.com/User.Read` | Read the signed-in user's tenant-local object ID with [Microsoft Graph](https://learn.microsoft.com/en-us/graph/api/user-get). The port allows that user only. |
| `https://management.azure.com/.default` | Read the sandbox group's region, network configuration and linked managed identities. |
| `https://management.azuredevcompute.io/.default` | Use the [Azure Sandboxes SDK](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) to provision and remove a sandbox in that group. |
| `499b84ac-1321-427f-aa17-267ca6975798/.default` | Only for [private Azure Repos](../../../docs/workspace-profiles.md#private-azure-repos) after you approve the repository. Azure CLI requests the [Azure DevOps resource](https://learn.microsoft.com/en-us/azure/devops/repos/git/auth-overview) by GUID. |

Only a private Azure Repos checkout requires the same user to have repository read access in Azure DevOps. If your organization supplies a Microsoft sign-in client, its registration also needs delegated Azure DevOps access and any required consent. Neither a PAT nor a repository secret in the group is required. Check that the workstation can reach `dev.azure.com` over HTTPS and the regional ACA management endpoint over WSS.

### Sandbox defaults

In **0.8.0 or later**, run **Remote-AHP: Sandboxes... → Configure Sandbox Defaults...**. This opens the relevant **User** settings on this machine. Set the group first. For a public group with Foundry and a saved sign-in preference, filling in the first three settings leaves just the sandbox name and the approval to confirm. Azure may still ask you to sign in.

| Setting under `remoteAhp.sandboxes.aca` | What to enter |
| --- | --- |
| `groupResourceId` | Full Azure resource ID of your existing group. It identifies the subscription and resource group. |
| `foundryAccount` | Optional account name with an existing Responses deployment. Default deployment is `gpt-5-nano`. Omit the URL and domain. |
| `managedIdentity` | Optional name of a user-assigned identity attached to the group with inference access. Supply the full resource ID if the same name appears twice. Leave blank to pick an identity or skip model registration each time. |
| `vnetConnection` | Optional approved outbound VNet connection for the group. A native manifest requesting one must match this name. Private ingress uses a separate IPv4 prompt. |
| `workspaceProfile` | Optional absolute local path to [remote-ahp.yaml](../../../docs/workspace-profiles.md), `devcontainer.json` or `sandbox.json`. Leave empty for the default container. |

For example, replace the sample values in **Preferences: Open User Settings (JSON)** with your group's values.

```json
{
  "remoteAhp.sandboxes.mode": "direct",
  "remoteAhp.sandboxes.aca.groupResourceId": "/subscriptions/<subscription-id>/resourceGroups/<resource-group>/providers/Microsoft.App/sandboxGroups/<group>",
  "remoteAhp.sandboxes.aca.foundryAccount": "teamfoundry",
  "remoteAhp.sandboxes.aca.managedIdentity": "mi-team-inference"
}
```

**Create Sandbox...** checks the group, network and attached identity again before asking for approval. **Create from File...** selects a local profile and keeps the other defaults. **Create with Other Settings...** skips all defaults once. To return to manual setup, clear all five fields. Changes apply only to new sandboxes. The extension ignores workspace and folder overrides for these [machine-scoped settings](https://code.visualstudio.com/api/references/contribution-points#contributes.configuration). Keep credentials out of settings.

The Insiders VSIX uses `remoteAhpInsiders.sandboxes.aca` in its own profile. Configure sign-in separately with **Use Azure CLI for ACA** or **Check Microsoft Sign-in for ACA**.

### Create and connect

Both editions offer **Create from Git...**, **Create from Folder...** and **Create from File...**. These choices keep your group and inference defaults and replace the selected project for this creation. [Choose your source](../../../docs/workspace-profiles.md) and check the project setup command before approval. For a saved YAML path or the empty base image, use the regular command below.

1. Choose **Create Sandbox...** under **Sandboxes...**. Accept the suggested name or give the workspace a unique name. If prompted, select a sign-in method for this sandbox. Azure CLI supplies the tenant. With VS Code Microsoft sign-in, enter the tenant GUID if prompted. Paste the full group resource ID if you haven't set [sandbox defaults](#sandbox-defaults).
2. The adapter checks the group. A private group requires an approved private ingress IPv4 address, matching DNS and a route to TCP 443. Leave the outbound VNet prompt empty if none is needed. An unlinked public group requires **Create with public ingress**. Both routes use Entra authentication on port 8080. Ambiguous configurations stop setup.
3. Runtime egress is denied except for the approved model, Git and package routes. If the group has user-assigned identities, you can choose one with inference rights and supply an existing Foundry account with the requested deployment. Private Foundry also requires its approved private IPv4 address. The adapter configures the Responses route and requests model registration at connection time. It does not deploy a model or send a test prompt.
4. Review the **billable** plan. Check the group, signed-in account, public or private access, model access and deletion time. For a profile also check the disk, image, files, setup command, repository access and package sources. **Show details** displays the resource group, subscription, tenant, user object ID, port policy and full managed identity ID when applicable. **Back to summary** returns to the decision. Only **Create with public ingress** or **Create with private ingress** starts provisioning. The extension verifies the effective port policy before saving the host key in Secret Storage.
5. Choose **Connect** or select the name later in **Connect to Host...**. The Marketplace edition [opens a separate Agents window](sandboxes.md#why-does-connect-open-another-window). Choose **Remote - AHP** there and open `/workspace`. Use manual approvals. Provisioning confirms host readiness and port policy. A successful upstream connection and a working model turn are separate checks.

### Reconnect, recover and delete

Reconnecting uses only the saved host key and ingress sign-in. Each sandbox keeps the original provider, account, tenant and destination for both reconnect and cleanup. For Azure CLI it also checks the active subscription. For VS Code it keeps the original application choice. Changing the profile default affects new sandboxes and configured or imported ACA connections. It cannot migrate a sandbox.

**Disconnect** stops the bridge. It leaves the remote workspace running. Export your work before deletion. The default idle suspension interval is 15 minutes. A project may request another interval. Deletion remains one hour after creation. A suspended or expired workspace may be unreachable. Connect never recreates it.

After disconnecting, open **Sandboxes...**, select the name and confirm **Delete Sandbox...**. The adapter checks the recorded creation label and the sandbox ID when known. It removes only the matching sandbox. **Forget Saved Credential...** removes local key access while keeping the recovery record. Use **Delete Sandbox...** for a record marked **Cleanup required**, including after interrupted setup or automatic expiry. Keep the original profile until removal is confirmed.

## Azure CLI

**Use this ACA option if your organization allows Azure CLI and you want to avoid registering your own editor client.** Azure CLI uses its Microsoft first-party public client. Managed Mode still needs the platform's gateway registrations and separate consent for personal connections. Entra still checks the signed-in user, tenant policy and Conditional Access. The group permissions, network route, sandbox port policy and Agent Host key all still apply.

1. Install [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) 2.54 or newer on the computer running VS Code. The local extension host must be able to find `az` on its PATH. Restart VS Code after installing it. Use a trusted CLI installation and your own user login in the Azure public cloud.
2. Sign in and select the subscription containing the group. Replace both placeholders. If the correct account is already active, the first two commands are optional.

   ```sh
   az login --tenant "<tenant-id>"
   az account set --subscription "<subscription-id>"
   az account show --query "{user:user.name,tenant:tenantId,subscription:id}" -o table
   ```

3. In the Command Palette run **Remote-AHP: Use Azure CLI for ACA**. Check the displayed user, tenant and subscription. Confirm to test [ACA ingress authentication](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth). A successful check saves this choice for the current profile. A failure or cancellation leaves the previous choice intact.
4. Run **Sandboxes...** or **Connect to Host...**. Leave the executable override empty. You can also pick **Azure CLI** for one sandbox during creation if there is no saved preference. That choice stays with the sandbox.

The extension calls `az account show` and [`az account get-access-token`](https://learn.microsoft.com/en-us/cli/azure/account#az-account-get-access-token) using fixed resource names and the verified subscription. It never runs `az login` or changes the active subscription. It saves the user name, tenant and subscription in extension state. Azure CLI manages its own sign-in cache. Remote AHP keeps the returned access tokens in memory and stores the separate Agent Host key in VS Code Secret Storage.

**If you change accounts or sign out**, the next check or WebSocket upgrade can fail. Restore the original CLI user and subscription, then reconnect. CLI sign-out does not notify VS Code or revoke an already open socket. Run **Disconnect** when you finish. To check ingress alone from the terminal, display only the expiration time.

```sh
az account get-access-token --resource https://auth.adcproxy.io --query expires_on -o tsv
```

**To switch back**, run **Check Microsoft Sign-in for ACA** and complete the check. **Clear ACA Sign-in Preferences** restores the built-in Microsoft default without signing you out of either provider. Neither command changes a running bridge or an existing sandbox. A failed sign-in never triggers a switch.

## User settings

Use only trusted destinations. Use WSS outside loopback. Set `auth` to `none`, `token` or `bearer` for a direct host. For named ACA hosts, configure the [session map and sign-in](https://github.com/zetomatoz/remote-ahp/blob/main/docs/connect.md). Azure hosts may specify a custom `sessionsFile` or optional `foundryAccount`. Select the account authorized for the sandbox port through [Azure CLI](#azure-cli) or [Microsoft sign-in](#microsoft-sign-in). The integrated bridge requests a current ingress token for that account on each upgrade. If the session is unavailable, restore the original sign-in and reconnect. Direct URLs skip both providers.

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

For a separately installed bridge, `remoteAhp.executable` can point to an absolute path to a compatible CLI supporting private `--stdio` discovery. Clear this setting to return to integrated sign-in. The override uses its own Azure credential provider and a file or prompt for its host key. The extension never searches PATH for the bridge. Imported workspaces require the integrated path.

## Administrator reference

### Can tenant-wide consent enable the built-in VS Code client?

**There are two different approvals.** A first-party application is one Microsoft owns. VS Code and Azure CLI each use their own client ID. Approval for one client to call a particular Microsoft API does not extend to the other.

| What is blocking access? | Who can resolve it? |
| --- | --- |
| [`AADSTS65002`](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes) for the default VS Code client and the ACA API | The Microsoft API owner must preauthorize that client for that API. A tenant administrator cannot add this Microsoft-side approval with **Grant admin consent**, by creating an enterprise application or by changing user consent policy. Use Azure CLI if approved, or an eligible organization-owned public client. |
| An eligible client needs admin approval for delegated permissions | An authorized tenant administrator can [grant tenant-wide admin consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent) once for the reviewed permissions, subject to policy. A single approved public client can serve many developers. |
| The signed-in user cannot read the group, manage sandboxes or reach the port | Check Azure roles, the authorized tenant and user on the port, and the network route separately. Entra consent does not grant resource access. |

For an approved organization-owned app, an administrator can open **Microsoft Entra admin center → Enterprise applications → All applications → the app → Permissions**, review the requested permissions and choose **Grant admin consent** for the tenant. Review the full set, including the [setup permissions](#before-creating-a-sandbox) if users will provision. Consent for ingress alone covers only that API. Consider requiring assignment and limiting use to approved developers. A tenant-wide grant applies broadly, so follow the organization's review process.

Do not paste Azure CLI’s client ID into the Microsoft sign-in prompt. Choose the Azure CLI command to use the real CLI. If the built-in VS Code client receives Microsoft preauthorization in the future, verify each required API again with the default client.

### When a tenant requires its own application

This macOS example covers ingress with a single-tenant public application. Creating sandboxes requires [additional permissions](#before-creating-a-sandbox). The extension does not create apps or grant permissions.

| Registration field | Desktop flow tested on macOS |
| --- | --- |
| Supported accounts | Single tenant, in the sandbox directory |
| Platform and redirect | Mobile and desktop applications, `http://localhost` for the local browser callback |
| Delegated permission | Azure Dev Compute Proxy · `AzureDevCompute.Proxy.ReadWrite.All` |
| Resource application ID | `9f34678b-7f96-4c6d-ac69-b06b1255b61e` (Microsoft resource, **never** enter it as your client ID) |
| Secret | None. The editor uses a public-client sign-in flow. |

An administrator may need to provision the Microsoft resource service principal first. Apply the organization's own consent policy. Provide the developer with the directory ID and **their approved application's** client ID.

The [Microsoft provider's tenant and client hints](https://github.com/microsoft/vscode/issues/115626) are provider-specific. Other broker and remote flows can need different redirect URIs. Verify those on your target platform. The extension runs in the local desktop extension host.

## Install from VSIX
For a local build, run **Extensions: Install from VSIX...** and select `dist/remote-ahp-<version>.vsix` after [building](#build-from-source). Reload existing editor windows.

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

The build writes the Marketplace package to `dist/`. The last command exercises the packaged entry points with a simulated editor and real loopback sockets.

### Preconfigure a private OpenShell build

After the source build above, put only the four fields from inside [the OpenShell settings object](#openshell) in a trusted JSON file outside the repository. From the repository root run

```sh
npm --prefix extensions/vscode run package -- /absolute/path/to/openshell.json
```

This produces both private editions in `dist/openshell/`. The four public values are visible in the package. Never put a credential in that file. The packages use the usual extension IDs, so use a dedicated profile and check your update policy. The public release verifier rejects packages with a pinned gateway.

## Publish a Marketplace release

The [VS Code Marketplace workflow](https://github.com/zetomatoz/remote-ahp/actions/workflows/marketplace.yml) publishes stable extension releases from `vscode-vX.Y.Z` tags. It accepts only the verified `remote-ahp-vscode` artifact and rejects proposed API declarations or an unexpected entry point. Ordinary pushes, pull requests and CLI tags do not publish.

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
