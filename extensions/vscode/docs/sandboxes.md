# Try Sandboxes in VS Code

Open **Remote-AHP: Sandboxes...** in your original editor window. In Insiders, run **Remote-AHP Insiders: Sandboxes...** in Agents. Leave the executable override empty. Both editions use the same provisioning choices and keep their own saved workspaces.

- **[OpenShell](setup.md#openshell)** is the default for new profiles in this build. Choose **Connect to OpenShell Sandbox**, sign in with Microsoft and approve the first creation. In Agents open `/sandbox/workspace`. Use the same command to reconnect.
- **[Managed Mode](#managed-mode)** uses Azure Container Apps (ACA) and remains the default in the published 0.13.0 extension. Your team supplies a gateway. It creates the sandbox and manages temporary Git permissions. [Optional Foundry inference](#optional-foundry-sign-in) requires version 0.13.0 or later and an updated gateway.
- **[Direct Mode](#direct-mode)** is an explicit choice. You need management access to a separate sandbox group. You can bring a project and configure Foundry.

> **Using 0.11.x?** Follow the [versioned guide](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.11.1/extensions/vscode/docs/sandboxes.md#enterprise-mode). That release calls Managed Mode **Enterprise Mode** and defaults to Direct.

## How the mode is selected

Use **Preferences: Open User Settings (JSON)**. Prefix each setting in the table with `remoteAhp.` in the standard edition or `remoteAhpInsiders.` in Insiders.

| User settings | What happens when you create a sandbox |
| --- | --- |
| Mode unset, OpenShell settings or preconfigured VSIX | Open your personal OpenShell workspace. |
| Mode unset, existing Managed or Enterprise gateway only | Continue using ACA Managed Mode. |
| `sandboxes.mode` set to `openshell` | Require the OpenShell gateway. |
| Mode unset, no gateway configured | Configure [OpenShell](setup.md#openshell) or choose **Use Direct Mode for This Setup...** if allowed. This choice lasts for one visit to the picker. |
| `sandboxes.mode` set to `managed` | A gateway is required. No Direct fallback is offered. |
| `sandboxes.mode` set to `direct` | Use Direct Mode for new workspaces if allowed. |
| `sandboxes.allowDirect` set to `false` | Block new Direct creation, including an explicit `direct` preference. |

The default for `sandboxes.allowDirect` is `true`. This is a local editor preference. Platform teams must [restrict Azure management permissions](../../../docs/enterprise.md#platform-setup) to protect the shared group.

Incomplete or conflicting gateway settings, sign-in errors, denials, cancellations and gateway failures never switch you to Direct. A saved workspace keeps its provider for reconnect, recovery and deletion. This applies to entries created in 0.11.x too.

## Managed Mode

For ACA Managed Mode, use an [Azure API Management (APIM) gateway](../../../docs/enterprise.md) prepared by your team. The gateway supplies the region, image, repository, network and lifetime. You need permission to use it and access to the approved Azure Repos repository. You don't need to clone anything locally or manage a sandbox group.

### One-time setup

1. Ask your platform team for the **endpoint**, **provisioning application ID** and **tenant ID**. Confirm the endpoint independently. It will receive an access token for the provisioning API.
2. Run **Preferences: Open User Settings (JSON)**. Add the settings below to your local user settings. Replace the example values. In Insiders, replace every `remoteAhp.` prefix with `remoteAhpInsiders.` and [enable the proposed API](insiders.md). Workspace settings and project files cannot choose this endpoint.
3. Choose **Use Azure CLI for ACA** after `az login --tenant <tenant-id>`, or use **Check Microsoft Sign-in for ACA** with the public client ID approved by your team. The public client ID identifies the editor. The application ID in the settings identifies the API. They are different. Keep the same account through cleanup.
4. Run **Sandboxes... → Connect Managed Git...**. Review the account. In the browser, use the same work identity to authorize Credential Manager for Azure DevOps. Return to VS Code and select **Check connection**. If VS Code asks for confirmation, verify the final address starts with `https://portal.azure.com/`. Copy only the value of the `code` or `consentCode` query parameter from that address. Stop at the next `&` if there is one. Never paste the entire URL, a Microsoft sign-in code or an access token. Cancel if unsure. You can also do this during creation.

```json
{
  "remoteAhp.sandboxes.mode": "managed",
  "remoteAhp.sandboxes.managed.endpoint": "https://example.azure-api.net/enterprise",
  "remoteAhp.sandboxes.managed.applicationId": "<provisioning-application-id>",
  "remoteAhp.sandboxes.managed.tenantId": "<tenant-id>"
}
```

The example explicitly pins Managed Mode. The tenant ID is optional. Keep the endpoint exactly as supplied, including the existing `/enterprise` path. It names the deployed API.

**Migrating from 0.11.x?** The legacy `enterprise` mode and complete `sandboxes.enterprise.*` settings still work. To rename them, update the mode and move all gateway keys together. Avoid mixing the two prefixes. Keep access to the original gateway until its workspaces have been removed.

### Optional Foundry sign-in

Managed inference requires an [updated gateway](../../../docs/managed-foundry.md) and version 0.13.0 or later of either edition. Your team selects the authentication method.

| Gateway plan | What you do |
| --- | --- |
| Git only | Skip Foundry setup. |
| Dedicated managed identity | Check the identity name at creation. No additional sign-in is needed. |
| Delegated developer access | Your work account needs inference access to the Foundry account. Authorize a separate connection below. |

1. Open **Remote-AHP: Sandboxes...** in the original editor or **Remote-AHP Insiders: Sandboxes...** in Agents. Choose **Connect Managed Foundry...** after configuring the gateway. Creation also prompts if this connection is missing.
2. Check the work account, application ID and deployment against your team's instructions. Approve only if you trust the platform to request inference as you. Sign in as the same developer in the browser, even if you chose Azure CLI earlier.
3. Return to the editor and select **Check connection**. If prompted, follow the same Azure portal code precautions as for Git, using the new Foundry tab. The gateway verifies the account and token exchange. This check sends no model prompt.

Before sending a new delegated chat turn, the bundled bridge waits for the extension to check your current plan and model connection. Renewal can take several seconds after a long pause. This check uses your original sign-in silently and sends no prompt. A failed check stops that turn before it reaches the sandbox. The extension never automatically resends a prompt.

If the connection expires or the browser used the wrong account, disconnect and repeat **Connect Managed Foundry...** with the original account, then reconnect. A failed check stops creation. It never switches to a managed identity or Direct Mode.

### Create, work and reconnect

Run Git commands inside the remote workspace using a shell or agent supplied by the platform. A regular VS Code terminal on your computer runs locally. Git-only gateways continue to provide Agent Host and Git without registering a model.

1. In **Sandboxes... → Create Managed Sandbox...**, give the workspace a local name. Review the repository, developer, region, lifetime and network. If the plan includes Copilot CLI, check the Foundry account, deployment and identity. **Show details** includes the group, disk and applicable identity or application ID. Confirm the billable creation and initial Git read.
2. The sandbox clones the default branch into `/workspace`. The gateway closes Git access before starting Agent Host. Select **Connect** and open `/workspace`. In the standard edition keep the first editor window open. Insiders stays in Agents.
3. Inspect and edit the checkout. Local commits require a Git author name and email. Committing does not require a grant. For a pull, run **Managed Git Access... → Grant read for 15 minutes** in the original window, then run `git pull --ff-only` in the sandbox. For a push, review the changes and branch first, then choose **Grant read and push for 2 minutes** and push to an approved branch. Repository permissions and branch policies still apply.
4. **Any process in that sandbox can use your approved Git operations during the window.** Run **Managed Git Access... → Revoke Git access** as soon as you finish. Disconnecting alone leaves the grant in effect until its deadline.
5. **Disconnect**, then **Connect to Host...** and select the same name in the same editor profile. Reconnect uses the saved host key, a new ingress access token and the saved model registration when present. The editor does not clone again, reopen Git or renew model consent.
6. Save your work remotely before the hour ends. Disconnect and use **Sandboxes...** to select the entry and **Delete Sandbox...**. This removes the workspace and its local key. Personal connections in Credential Manager remain available for future workspaces. Ask your operator to remove any you no longer need.

On interrupted setup, use the recovery entry in **Sandboxes...** before trying again. If that fails, give the operator your account, gateway and approximate creation time. Never send browser links or keys.

### Try Copilot CLI with Git access closed

**Any sandbox process can incur model charges attributed to you.** Revoking Git access or disconnecting leaves inference enabled. ACA adds the token outside the sandbox. Usage reports can [map a dedicated managed identity to you](../../../docs/managed-foundry.md#report-token-usage-by-developer) or [use your delegated caller ID](../../../docs/delegated-usage.md) when diagnostics include it.

In Insiders, [review the model settings](insiders.md#install-and-connect) first. After checkout, select the remote Copilot CLI agent and the approved deployment in Agents. With Git access closed, send the prompt `Reply with READY without using any tools.` Repeat after reconnect to test inference separately from the connection. Delete the sandbox when finished.

## Direct Mode

For repeated use, set `remoteAhp.sandboxes.mode` to `direct` in User Settings (`remoteAhpInsiders.sandboxes.mode` in Insiders). For a single setup with neither mode nor gateway configured, select **Use Direct Mode for This Setup...** when you open **Sandboxes...**.

Use this guide to create one Azure Container Apps (ACA) sandbox, connect twice and remove it. **You should see two connections to the same workspace and zero prompts for an Agent Host key.** Your selected provider might require a fresh sign-in.

**Cost and lifetime.** Approval creates a billable sandbox. Defaults are 2 vCPUs, 4 GiB of memory and suspension after 15 idle minutes. A project can change those settings. Review the effective values before creation. Azure is asked to delete the sandbox one hour after creation. Test reconnect promptly and export any work you need.

### 1. Get the group ID

You need an **existing sandbox group**. The extension creates one sandbox inside it. Ask the platform team to [prepare the group](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-bicep) and give you its resource ID. The extension reads the region from the group. With 0.8.0, use East US 2.

| Have this ready | What to use |
| --- | --- |
| Microsoft account and tenant ID | Use the account that can read the group in Azure Resource Manager and manage its sandboxes. Microsoft's quickstart uses the **Container Apps SandboxGroup Data Owner** role scoped to that group for data access. |
| Sandbox group resource ID | Copy the full ID of the **sandbox group**. The Azure resource group ID alone is too short. See the example below. |
| Application ID for VS Code sign-in only | Azure CLI needs no custom client ID. VS Code Microsoft sign-in may need your organization’s approved **public client ID**. The [standard setup permissions](setup.md#sandboxes) cover ACA ingress, Microsoft Graph, Azure Resource Manager and sandbox management. An application approved only for ingress may work for Connect and fail during setup. |
| Private group only | Connect to the approved network. Get the private ingress IPv4 address from your platform team. Private DNS must resolve the sandbox host to that address, with TCP 443 reachable. |

Replace all three placeholders with your group's values.

```text
/subscriptions/<subscription-id>/resourceGroups/<resource-group>/providers/Microsoft.App/sandboxGroups/<sandbox-group>
```

You can run this test without Foundry. You need no local Node.js, session map or `host.key`. Install Azure CLI only if you select that sign-in method. If your operator already gave you a map and key, use [Import ACA Workspace](../README.md#use-an-assignment-from-your-operator) instead of creating another sandbox.

### 2. Install the extension

[Install Remote - AHP](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) in VS Code desktop 1.151 or later. Leave `remoteAhp.executable` empty. Run the commands in the original editor window and keep the same profile through cleanup.

### 3. Sign in before creating anything

Open the Command Palette with **⇧⌘P** on macOS or **Ctrl+Shift+P** on Windows and Linux. Choose one method. The sign-in check verifies token acquisition. Setup checks group access separately.

#### VS Code Microsoft sign-in

1. Run **Remote-AHP: Check Microsoft Sign-in for ACA**. Enter the tenant ID. Enter the approved public client ID or leave the second field blank for VS Code's default application.
2. Choose your Microsoft account. Wait for **Remote - AHP received an ACA ingress token from VS Code**. Later prompts for other permissions must use the same account.

#### Optional Azure CLI sign-in

Use this path only if your build includes [Use Azure CLI for ACA](setup.md#azure-cli).

1. In a local terminal, run `az login --tenant "<tenant-id>"` and `az account set --subscription "<subscription-id>"`. Use the subscription from the group resource ID. Follow [Azure CLI setup](setup.md#azure-cli) if the editor cannot find `az`.
2. Run **Remote-AHP: Use Azure CLI for ACA**. Check the user, tenant and subscription, then confirm **Use Azure CLI**.
3. Wait for **Azure CLI selected. ACA ingress token verified.** Skip the Microsoft sign-in command. Keep this CLI user and subscription active through cleanup.

### 4. Create and connect

**Reusing the same group?** In version 0.8.0 or later, choose **Remote-AHP: Sandboxes... → Configure Sandbox Defaults...** once. Enter the [group ID and optional Foundry settings](setup.md#sandbox-defaults). Next time, **Create Sandbox...** skips those questions. Use **Create with Other Settings...** for a one-off change.

1. Run **Remote-AHP: Sandboxes...**. If using the one-time option, choose **Use Direct Mode for This Setup...**. Select **Create Sandbox...** beside **Azure Container Apps**. Accept the suggested name or enter a local name such as `first-aca`.
2. If prompted, paste the sandbox group resource ID. Azure CLI supplies the tenant. With editor sign-in, check each permission prompt. Only private groups need an approved ingress IPv4 address. If an outbound VNet is needed, save its approved name in [sandbox defaults](setup.md#sandbox-defaults).
3. If offered, choose **No model registration** for a connection-only test. The default workspace blocks outbound requests after setup. To try a model, select a group identity with inference rights and enter an existing Foundry account with a `gpt-5-nano` deployment. Private Foundry needs its approved private IP too. See [Foundry setup](setup.md#create-and-connect).
4. Review the group, account, network exposure and lifetime. Use **Show details** to check the Azure IDs and permissions. **Cancel here to stop before any sandbox is created.** Approve **Create with private ingress** or **Create with public ingress** only if your organization allows that route.
5. Wait for the provisioned message and choose **Connect**. If you dismissed it, run **Remote-AHP: Connect to Host...** and choose `first-aca` marked **Sandbox**.
6. In the new Agents window choose **Remote - AHP** in the environment picker and open `/workspace`. Use folder isolation if offered. No model prompt is required.

#### Try a project instead of the empty workspace

Choose **Create from Folder...** at step 1 and select [demos/dotnet](../../../demos/dotnet/). Alternatively choose **Create from File...** and select [remote-ahp.yaml](../../../demos/dotnet/remote-ahp.yaml). Both discover the pinned .NET 10 container. Check the four files, restore command and public NuGet reads in the plan. The [demo guide](../../../demos/dotnet/) also shows how to use the Git version with no local project upload. With 0.8.0 choose the older [sandbox.json](../../../demos/dotnet/sandbox.json). A bare `devcontainer.json` selects only a container.

**Create from Git...** accepts an HTTPS URL for public GitHub or, starting with version 0.10.0, [private Azure Repos](../../../docs/workspace-profiles.md#private-azure-repos). Paste the URL without a password. For Azure Repos, confirm **Read repository** for your signed-in account. Review the pinned revision, container and commands before approving the separate billable creation. The repository stays in the sandbox and reconnect never fetches it again. See [project configuration](../../../docs/workspace-profiles.md) for tags, subdirectories, native ACA options and upload limits.

The portal shows the Linux system of the ACA sandbox. The Agents folder picker shows the filesystem of `ahp-workspace`, the **single developer container inside it**. In the default setup choose `/workspace`. Use the profile's `workspaceFolder` when it differs. Opening a folder in Agents never provisions a second container. See [where the workspace lives](../../../docs/architecture.md#where-the-workspace-lives).

#### Test private Azure Repos with Azure CLI

1. Select [Azure CLI](#optional-azure-cli-sign-in) using the same account that can read both the sandbox group and the repository. Group membership alone grants no repository access. Use a small, approved test repository. Every file in the selected revision will be visible inside the sandbox.
2. Run **Remote-AHP: Sandboxes... → Create from Git...**. Paste the HTTPS clone URL, such as `https://dev.azure.com/fabrikam/Tools%20Team/_git/Payments`. Give the sandbox a name, for example `private-repos-test`. Supply the full sandbox group ID if prompted.
3. Check the account and URL before choosing **Read repository**. This reads the commit and project configuration for preview. You can cancel at the next confirmation without creating a sandbox. If this step fails, check the active tenant, repository read permission and workstation access to Azure DevOps.
4. For a chat test, choose a model identity and account if prompted. Review the commit against the default branch in Azure Repos. Confirm the image, setup command, destination, cost and network access before approving creation. The transfer requires an ACA management WebSocket. Keep VS Code open.
5. Choose **Connect**. In Agents, open **Remote - AHP** and the folder shown in the plan. With a model configured, ask “Run only `git rev-parse HEAD` and `git remote get-url origin`. Report the results without contacting the remote.” Verify the commit and clean HTTPS URL. The account token stays on the workstation.
6. [Reconnect](#5-verify-reconnect-after-reload) to the same name. Expect no new repository approval, fetch or host-key prompt. [Delete the sandbox](#6-remove-the-test-sandbox) when finished. A one-time checkout supplies no continuing Git access.

#### What does public access mean?

Anyone on the internet can reach the Azure sign-in check. The extension configures [Entra access on that port](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth) for just the user shown. Azure checks that user before forwarding a connection from HTTPS port 443 to the sandbox listener on port 8080. The listener checks the key saved in VS Code. It uses a separate internal credential to connect to Agent Host. New workspaces keep the [client key outside the developer container](../../../docs/architecture.md#who-creates-the-host-key). Choose a private group if your organization requires private networking.

In Direct Mode the managed identity lets the sandbox send model requests to the selected Foundry account. Choosing it leaves the list of users allowed to connect unchanged. After setup, the sandbox blocks other outbound traffic except the Git and package routes you explicitly approve in a profile.

#### Why does Connect open another window?

**Your original VS Code window runs the connection.** The Marketplace edition launches Agents with a temporary profile so it can find that connection without changing your normal editor settings. Keep the original window open. Closing or reloading it stops the connection.

**The Agents window is where you chat.** Select **Remote - AHP** and open `/workspace`. Your prompts, file operations and approved commands use the same remote sandbox. Opening Agents creates no additional Azure resources.

```mermaid
flowchart TB
    agents["Agents window<br/>Chat and approve commands"]
    editor["Original VS Code window<br/>Keep open for sign-in and the connection"]
    sandbox["One Azure sandbox<br/>Agent Host, Copilot CLI and /workspace"]
    agents <-->|Local connection| editor
    editor <-->|Secure WebSocket| sandbox
```

**Check the connection.** Run **Remote-AHP: Show Connection Log** in the original window. Look for **Connected to Agent Host.** Opening Agents alone does not confirm the remote connection. The [Insiders VSIX](insiders.md) runs both parts in the same Agents window.

### 5. Verify reconnect after reload

1. Close the separate Agents window.
2. Run **Remote-AHP: Disconnect**, then **Developer: Reload Window** in the window where you started the connection.
3. Run **Remote-AHP: Connect to Host...** and choose the same saved `first-aca` entry. Do not create a second sandbox or type a WebSocket URL.
4. Select the same remote environment and open `/workspace` again. In the connection log, look for **Using saved Agent Host key from VS Code Secret Storage.** followed by **Connected to Agent Host.** You should never have to type the host key. With Azure CLI selected, also check for **Received an ACA access token from Azure CLI.** A new login or folder trust prompt is a separate check.

### 6. Remove the test sandbox

Save your work first. Close the separate Agents window. Run **Remote-AHP: Disconnect** → **Remote-AHP: Sandboxes...** → **first-aca** → **Delete Sandbox...**. Check the group and sandbox ID, then confirm **Delete Sandbox**. Wait for **Sandbox removal confirmed. Local assignment cleared.** Reopen **Sandboxes...** and check that the entry is gone. The existing group stays in Azure.

**Disconnect** stops the bridge. **Forget Saved Credential...** removes local key access. Neither deletes the remote workspace.

### If something goes wrong

| Symptom | Next check |
| --- | --- |
| No Sandboxes command | Check the installed version, active profile and window. Use a trusted local window. |
| Sign-in fails with `AADSTS65002` | Select Azure CLI if permitted or use an [approved public client](setup.md#when-a-tenant-requires-its-own-application). [Tenant-wide consent cannot fix this error](setup.md#can-tenant-wide-consent-enable-the-built-in-vs-code-client). |
| CLI sign-in or reconnect fails | Run `az account show` locally and restore the original user, tenant and subscription. Changing the profile preference only affects new sandboxes and configured or imported connections. |
| Sign-in passes but setup fails | Note the reported phase. Check Graph access, group read access, sandbox management permission, group region and the selected account. |
| Agents opens but never connects | Check the connection log, sandbox state and group network route. For a private group, check VPN, DNS and TCP 443. Connect never recreates an expired sandbox. |
| A host key prompt appears | Cancel. Choose the saved entry marked **Sandbox** in the original profile. Do not paste a token or the endpoint into settings. |
| **Cleanup required** or removal unconfirmed | Keep the profile. Restore the original account and access, then retry **Delete Sandbox...** from that entry. Ask the group operator to verify the sandbox if cleanup still fails. |

When reporting a problem, include the extension and editor versions, operating system, setup phase, public or private route, and whether each connection succeeded. Omit tokens, private addresses, authentication output and profile files.
