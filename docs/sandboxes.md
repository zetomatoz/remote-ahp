# Sandboxes

An AHP client needs a running Agent Host, a reachable address and the credentials the host requires. **Connect** uses those inputs. For the default [OpenShell](../infra/openshell/README.md) setup in this checkout, sign in and approve a personal workspace once. The platform remembers the owner. Disconnecting leaves the workspace available for the next session. The rest of this page covers Azure Container Apps (ACA). **Sandboxes** prepares a new workspace and saves an assignment so you can connect by name. If your team already prepared a host, go straight to the [connection guide](connect.md).

## From creation to cleanup

For ACA, choose [Managed Mode](enterprise.md) to use your team’s gateway. The platform controls the image, repository and network. Developers receive an API endpoint and application ID. [Direct Mode](../extensions/vscode/docs/sandboxes.md#direct-mode) requires an explicit choice and developer management rights on a separate group. Both modes share the lifecycle below and can coexist in one editor profile.

```mermaid
flowchart TB
    plan["Review provider, identity, cost and lifetime"] -->|Approve| create["Create workspace and start Agent Host"]
    create --> verify["Verify access and save the assignment"]
    verify --> ready["Saved workspace"]
    ready -->|Connect| active["Active bridge"]
    active -->|Disconnect| ready
    ready -->|Confirm deletion| remove["Check ownership and remove workspace"]
    remove -->|Absence verified| done["Clear local record"]
    create -.->|Interrupted| recovery["Keep recovery record until cleanup succeeds"]
    verify -.->|Interrupted| recovery
    recovery -->|Retry cleanup| remove
```

| Action | What changes | What remains |
| --- | --- | --- |
| Disconnect | The bridge closes and its local token stops working. | The remote workspace and saved credentials remain available until expiry or removal. |
| Forget Saved Credential | The client removes its saved key and any associated import. | The remote key stays valid. For a sandbox you created, the cleanup record remains. |
| Delete Sandbox | The provider checks ownership, removes the sandbox and verifies absence. | The existing group stays in place. Export work you need before deletion. |

The [provider contracts](architecture.md#sandbox-providers) cover provisioning, credential consent, the sandbox lifecycle and temporary egress access. The [provider registry](../extensions/vscode/src/sandboxAdapters.ts) loads management code only for explicit sandbox operations. Connecting to a prepared workspace needs no creation rights. A successful connection lets the client discover the host. Running a model turn also requires an agent, a model and access to inference.

## Azure Container Apps implementation

Azure Container Apps (ACA) is the first provider. In VS Code, run **Remote-AHP: Sandboxes...** and follow the [walkthrough](../extensions/vscode/docs/sandboxes.md). Your platform team supplies an existing group, networking, permissions and any optional model deployment. Creation is billable.

### Managed Mode

[Configure your gateway](../extensions/vscode/docs/sandboxes.md#managed-mode), authorize your personal Git connection and review the approved repository and image. The gateway creates the sandbox under its own identity. The sandbox clones the repository. The gateway closes Git access before Agent Host starts. Review [Git authorization and renewal](enterprise.md#how-it-works) before granting additional access. Disconnecting leaves an active grant in place.

With [Managed inference](managed-foundry.md), both editions show the approved Foundry deployment and who will call it. Delegated access uses a separate personal connection. A dedicated managed identity needs no extra sign-in. Revoke Git to close repository access and delete the workspace to stop its model access.

### Direct Mode

[Select Direct Mode](../extensions/vscode/docs/sandboxes.md#direct-mode). Choose [Azure Repos](workspace-profiles.md#private-azure-repos), a public GitHub repository, a folder or [remote-ahp.yaml](workspace-profiles.md). The adapter discovers the container, resolves the approved revision or file list and checks any native ACA manifest before creating a sandbox. The group determines the region. The reference disposable infrastructure still uses East US 2.

The VS Code adapter reads [sandbox defaults](../extensions/vscode/docs/setup.md#sandbox-defaults) from user settings only. It checks the group in Azure each time, derives public or private access from the group and resolves any configured managed identity against the group's current attachments. The summary and **Show details** describe the same plan. Only explicit approval starts creation. Reconnect and deletion use the original saved assignment and ownership record, even if the defaults have changed.

```mermaid
flowchart TB
    ext["VS Code extension<br/>Commands, progress, SecretStorage"]
    ops["Operator or automation"]
    setup["ACA provisioning library<br/>Create, verify and remove"]
    cli["Embedded TypeScript bridge<br/>Connect by name"]
    client["VS Code Agents or another AHP client"]
    port["ACA ingress<br/>Entra port policy"]
    host["Sandbox<br/>Agent Host and workspace"]
    ext -.->|Sandboxes · ACA adapter| setup
    ops -->|Current demo operator| setup
    setup -->|Install host and stage key verifier| host
    setup -->|Configure and read back policy| port
    ext -->|Host credential callback| cli
    client <-->|Loopback WebSocket| cli
    cli <-->|WSS with both credentials| port
    port <-->|Authorized upgrade| host
```

The [ACA adapter](../extensions/vscode/src/sandboxes/aca.ts) checks the group and identifies the developer. The [provisioning library](../packages/aca-provisioning/) saves a recovery checkpoint with a unique label before creation and another with the sandbox ID as soon as it is available. The sandbox starts with no exposed ports. Setup limits downloads, applies the runtime egress policy and starts the host.

- **Private ingress** requires the approved private IP, matching DNS and a route to TCP 443. The bridge pins the connection to the approved IP while checking the TLS hostname. An outbound VNet connection is independent. A project can request a connection that matches the approved user setting.
- **Public ingress** requires explicit approval and the regional hostname returned by ACA. A private connection failure never switches to public ingress.

Both routes restrict the port to the intended developer. The identity used to manage the sandbox, the developer’s ingress authorization and the optional workload identity for [Foundry](connect.md#foundry) have separate responsibilities.

## Host token lifecycle

Both modes use a host key and an Entra token. In [Managed Mode](enterprise.md#how-it-works) the gateway receives only the verifier during setup. The steps below follow a **Direct Mode** workspace.

The developer needs one saved **host key** and a valid **Entra sign-in**. The bridge creates its own temporary local token. In Direct Mode the sandbox creates an internal token for the hop to Docker. The last two are handled automatically.

```mermaid
flowchart TB
    provision["Provisioning library generates a random host key"] -->|SHA-256 verifier only| listener["Unprivileged listener in the sandbox"]
    listener -->|Check that Agent Host accepts a separate internal token| docker["Agent Host in ahp-workspace"]
    docker --> ready["Publish port and verify the Entra policy"]
    ready -->|After verification| save["Save the original key in VS Code Secret Storage"]
    save -->|Connect or reconnect| bridge["Bridge loads the key for this destination"]
    bridge -->|WSS with Entra bearer and host key| ingress["ACA checks the developer"]
    ingress --> check["Listener compares the presented key with the verifier"]
    check -->|New upgrade with the internal token| active["AHP session"]
```

1. **Create.** The library uses [the selected disk and developer container](workspace-profiles.md). It generates the client key after setup. It uploads a verifier to the sandbox and starts a listener that keeps this verifier in memory.
2. **Store.** For self-service creation the extension receives the client key through a callback and saves it in Secret Storage. No `host.key` handoff file is needed on either computer. The sandbox gets a different internal credential through standard input. The launcher discards the Agent Host startup banner.
3. **Connect.** The extension checks the saved sandbox ID, exact hostname and private IP where applicable. The bridge sends the key in `tkn` and a current Entra token in the HTTP upgrade. The listener replaces the key before opening the internal WebSocket.
4. **Reconnect.** The same saved sandbox uses the original provider and account. The next bridge gets a new [local token](architecture.md#local-token-security). Changing the profile does not run setup again.

This design applies to newly provisioned workspaces. Older sandboxes can still contain `~/host.key` and `~/host.log`. An agent running as the owner can read those files. Export work and recreate the sandbox to switch. See [the authentication boundary](architecture.md#who-creates-the-host-key) and [the two filesystems](architecture.md#where-the-workspace-lives) for what users with privileged sandbox access can do.

### Operator handoff and rotation

The [demo operator](../demos/vscode-aca/) writes a protected `host.key` beside a single-entry `sessions.json`. After [import](../extensions/vscode/README.md#use-an-assignment-from-your-operator), the developer keeps the map and can remove the handoff key file. The standalone CLI takes the key through redirected standard input.

For a lost or compromised key, the operator must close admission, end active connections and replace the host credential or recreate the sandbox. Verify that the old credential fails before restoring access. Forgetting a local key cannot revoke remote access. Automated rotation and managed delivery to another developer are outside the current provider.
