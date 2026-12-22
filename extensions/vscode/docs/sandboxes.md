# Try Sandboxes in VS Code

Use this guide to create one Azure Container Apps (ACA) sandbox, connect twice and remove it. **You should see two connections to the same workspace and zero prompts for an Agent Host key.** Your selected provider might require a fresh sign-in.

**Cost and lifetime.** You can check sign-in and preview the plan for free. Approving creation starts a billable sandbox with 2 vCPUs and 4 GiB of memory. It requests suspension after 15 idle minutes and deletion one hour after creation. Test reconnect right away and save anything you need outside the sandbox.

## 1. Get the group ID

You need an **existing East US 2 sandbox group**. The extension creates a sandbox inside it. If you only have an Azure subscription, ask the platform team to [prepare a group](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) first. Stop before the quickstart's sample sandbox and cleanup steps.

| Have this ready | What to use |
| --- | --- |
| Microsoft account and tenant ID | Use the account that can read the group in Azure Resource Manager and manage its sandboxes. Microsoft's quickstart uses the **Container Apps SandboxGroup Data Owner** role scoped to that group for data access. |
| Sandbox group resource ID | Copy the full ID of the **sandbox group**. The Azure resource group ID alone is too short. See the example below. |
| Application ID for VS Code sign-in only | Azure CLI needs no custom client ID. VS Code Microsoft sign-in may need your organization’s approved **public client ID**. The [four permissions used by setup](setup.md#sandboxes) cover ACA ingress, Microsoft Graph, Azure Resource Manager and sandbox management. An application approved only for ingress may work for Connect and fail during setup. |
| Private group only | Connect to the approved network. Get the private ingress IPv4 address and existing sandbox VNet connection name. Private DNS must resolve the sandbox host to that address, with TCP 443 reachable. |

Replace all three placeholders with your group's values.

```text
/subscriptions/<subscription-id>/resourceGroups/<resource-group>/providers/Microsoft.App/sandboxGroups/<sandbox-group>
```

You can run this test without Foundry. You need no local Node.js, session map or `host.key`. Install Azure CLI only if you select that sign-in method. If your operator already gave you a map and key, use [Import ACA Workspace](../README.md#use-an-assignment-from-your-operator) instead of creating another sandbox.

## 2. Install the extension

[Install Remote - AHP](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) in VS Code desktop 1.151 or later. Leave `remoteAhp.executable` empty. Run the commands in the original editor window and keep the same profile through cleanup.

## 3. Sign in before creating anything

Open the Command Palette with **⇧⌘P** on macOS or **Ctrl+Shift+P** on Windows and Linux. Choose one method. The sign-in check verifies token acquisition. Setup checks group access separately.

### VS Code Microsoft sign-in

1. Run **Remote-AHP: Check Microsoft Sign-in for ACA**. Enter the tenant ID. Enter the approved public client ID or leave the second field blank for VS Code's default application.
2. Choose your Microsoft account. Wait for **Remote - AHP received an ACA ingress token from VS Code**. Later prompts for other permissions must use the same account.

### Optional Azure CLI sign-in

Use this path only if your build includes [Use Azure CLI for ACA](setup.md#azure-cli).

1. In a local terminal, run `az login --tenant "<tenant-id>"` and `az account set --subscription "<subscription-id>"`. Use the subscription from the group resource ID. Follow [Azure CLI setup](setup.md#azure-cli) if the editor cannot find `az`.
2. Run **Remote-AHP: Use Azure CLI for ACA**. Check the user, tenant and subscription, then confirm **Use Azure CLI**.
3. Wait for **Azure CLI selected. ACA ingress token verified.** Skip the Microsoft sign-in command. Keep this CLI user and subscription active through cleanup.

## 4. Create and connect

1. Run **Remote-AHP: Sandboxes...** and choose **Create Sandbox...** beside **Azure Container Apps**. Choose a local name such as `first-aca`.
2. Paste the sandbox group resource ID. Azure CLI supplies the tenant. With editor sign-in, check each permission prompt. For a private group, enter the approved private IP and VNet connection name.
3. If offered, choose **No model registration** for a connection-only test. Runtime egress is denied. To try a model, select a group identity with inference rights and enter an existing Foundry account with a `gpt-5-nano` deployment. Private Foundry needs its approved private IP too. See [Foundry setup](setup.md#create-and-connect).
4. Review the subscription, group, account, network exposure and lifetime. **Cancel here to stop before any sandbox is created.** Approve **Create with private ingress** or **Create with public ingress** only if the displayed route is allowed. Both routes require Entra authorization.
5. Wait for the provisioned message and choose **Connect**. If you dismissed it, run **Remote-AHP: Connect to Host...** and choose `first-aca` marked **Sandbox**.
6. In the new Agents window choose **Remote - AHP** in the environment picker and open `/workspace`. Use folder isolation if offered. No model prompt is required.

**Check the connection.** Run **Remote-AHP: Show Connection Log** in the window that started the bridge. Look for **Connected to Agent Host.** Opening Agents or registering the local bridge alone does not confirm the remote WebSocket connection.

## 5. Verify reconnect after reload

1. Close the separate Agents window.
2. Run **Remote-AHP: Disconnect**, then **Developer: Reload Window** in the window where you started the connection.
3. Run **Remote-AHP: Connect to Host...** and choose the same saved `first-aca` entry. Do not create a second sandbox or type a WebSocket URL.
4. Select the same remote environment and open `/workspace` again. In the connection log, look for **Using saved Agent Host key from VS Code Secret Storage.** followed by **Connected to Agent Host.** You should never have to type the host key. With Azure CLI selected, also check for **Received an ACA access token from Azure CLI.** A new login or folder trust prompt is a separate check.

## 6. Remove the test sandbox

Save your work first. Close the separate Agents window. Run **Remote-AHP: Disconnect** → **Remote-AHP: Sandboxes...** → **first-aca** → **Delete Sandbox...**. Check the group and sandbox ID, then confirm **Delete Sandbox**. Wait for **Sandbox removal confirmed. Local assignment cleared.** Reopen **Sandboxes...** and check that the entry is gone. The existing group stays in Azure.

**Disconnect** stops the bridge. **Forget Saved Credential...** removes local key access. Neither deletes the remote workspace.

## If something goes wrong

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
