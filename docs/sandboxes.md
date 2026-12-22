# Sandboxes

An AHP client needs a running Agent Host, a reachable address and the credentials the host requires. **Connect** uses those inputs. **Sandboxes** prepares a new workspace and saves an assignment so you can connect by name. If your team already prepared a host, go straight to the [connection guide](connect.md).

## From creation to cleanup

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

The [provider registry](../extensions/vscode/src/sandboxes.ts) loads management code only for explicit sandbox operations. Connecting to a prepared workspace needs no creation rights. A successful connection lets the client discover the host. Running a model turn also requires an agent, a model and access to inference.

## Azure Container Apps implementation

Azure Container Apps (ACA) is the first provider. In VS Code, run **Remote-AHP: Sandboxes...** and follow the [walkthrough](../extensions/vscode/docs/sandboxes.md). Your platform team supplies an existing East US 2 group, networking, permissions and any optional model deployment. Creation is billable.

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
    setup -->|Install host and key| host
    setup -->|Configure and read back policy| port
    ext -->|Host credential callback| cli
    client <-->|Loopback WebSocket| cli
    cli <-->|WSS with both credentials| port
    port <-->|Authorized upgrade| host
```

The [ACA adapter](../extensions/vscode/src/sandboxes/aca.ts) checks the group and identifies the developer. The [provisioning library](../packages/aca-provisioning/) saves a recovery checkpoint with a unique label before creation and another with the sandbox ID as soon as it is available. The sandbox starts with no exposed ports. Setup limits downloads, applies the runtime egress policy and starts the host.

- **Private ingress** requires the approved private IP, matching DNS and a route to TCP 443. The bridge pins the connection to the approved IP while checking the TLS hostname.
- **Public ingress** requires explicit approval and the regional hostname returned by ACA. A private connection failure never switches to public ingress.

Both routes restrict the port to the intended developer. The identity used to manage the sandbox, the developer’s ingress authorization and the optional workload identity for [Foundry](connect.md#foundry) have separate responsibilities.

## Host token lifecycle

ACA uses three credentials. The **host key** lasts across connections. The bridge requests a current **Entra access token** for each upstream WebSocket. A fresh **local token** protects each bridge launch.

```mermaid
sequenceDiagram
    participant P as ACA provisioner
    participant H as Agent Host
    participant G as ACA ingress
    participant V as VS Code
    participant S as Secret Storage
    P->>H: Install random host key and start with ingress closed
    H-->>P: Ready
    P->>G: Restrict port to the developer and read back policy
    alt Policy and endpoint verified
        P->>V: Deliver assignment and key via saveKey
        V->>S: Save key for the verified destination
    else Verification fails
        P->>P: Attempt cleanup and retain record if unconfirmed
    end
```

The provisioner generates a random 32-byte key and installs it in a restricted file outside the checkout. The host reads it through `--connection-token-file`. Code running as the host user can read that file. Use separate sandboxes for different trust boundaries. Self-service setup writes no host key file on the workstation.

```mermaid
sequenceDiagram
    participant C as AHP client
    participant B as VS Code bridge
    participant S as Secret Storage
    participant G as ACA ingress
    participant H as Agent Host
    loop Each launch or reconnect
        B->>B: Validate saved sandbox and destination
        B->>S: Request matching host key
        S-->>B: Saved key
        B-->>C: New loopback endpoint and local token
        C->>B: Open local WebSocket
        B->>G: Secure upgrade with current Entra bearer and host key
        G->>H: Forward authorized upgrade
        H-->>B: Accept matching host key
        B->>B: On Disconnect, close sockets and invalidate local token
    end
```

The extension checks the sandbox ID, hostname and private address where applicable before reusing a key. Reconnect uses the original sign-in method and account. A changed destination or identity stops the attempt. See [local token security](architecture.md#local-token-security) for how the client receives the temporary credential.

### Operator handoff and rotation

The [demo operator](../demos/vscode-aca/) writes a protected `host.key` beside a single-entry `sessions.json`. After [import](../extensions/vscode/README.md#use-an-assignment-from-your-operator), the developer keeps the map and can remove the handoff key file. The standalone CLI takes the key through redirected standard input.

For a lost or compromised key, the operator must close admission, end active connections and replace the host credential or recreate the sandbox. Verify that the old credential fails before restoring access. Forgetting a local key cannot revoke remote access. Automated rotation and managed delivery to another developer are outside the current provider.
