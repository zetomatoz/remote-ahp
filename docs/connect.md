# Connect an AHP client

Your client opens a local WebSocket, negotiates AHP with the remote Agent Host and handles sessions and tool approvals. Remote AHP authenticates the connection and forwards messages. Use the [VS Code extension](../extensions/vscode/) or the [Node CLI or library](../packages/remote-ahp/).

## Choose a destination

```mermaid
flowchart TB
    start{"What did your operator provide?"}
    start -->|Server URL| url["connect URL"]
    start -->|ACA assignment| name["connect NAME"]
    start -->|Only a sandbox group| setup["Create a workspace in Sandboxes"]
    setup -->|Saved assignment| name
    url --> direct["Direct WebSocket<br/>None, host token or bearer"]
    name --> route{"Assigned route"}
    route -->|Private| privateIP["Match DNS and pin the approved IP"]
    route -->|Explicitly public| publicHost["Validate regional hostname"]
    privateIP --> aca["ACA ingress<br/>Entra bearer and host key"]
    publicHost --> aca
    aca --> host["Agent Host"]
    direct --> host
```

Use a [direct URL](#direct-server) for an independent server and a [name](#azure-sandbox) for ACA, even if you know the sandbox hostname. A failed check stops the connection. To prepare a fresh host, start with [Sandboxes](sandboxes.md).

## Before you connect

The operator must start a compatible Agent Host, authorize the intended developer and provide a trusted assignment. **Connect** starts the local listener. It does not create or resume a sandbox. See [provisioning](architecture.md#before-the-first-connection).

### Azure sandbox

You need an identity authorized on the sandbox port and a copy of the key that Agent Host reads at startup. [The authentication diagram](architecture.md#authentication) shows where each check happens.

#### VS Code extension

Run **Remote-AHP: Check Microsoft Sign-in for ACA** with the account authorized for the port. If your build offers **Use Azure CLI for ACA**, you can [select that provider](../extensions/vscode/docs/setup.md#azure-cli) instead.

- To create your own workspace in an approved group, use [Sandboxes](../extensions/vscode/docs/setup.md#sandboxes). The extension saves the key and assignment directly. Select the name in **Connect to Host...** on subsequent visits.
- For a single assignment, run **Remote-AHP: Import ACA Workspace...** with the full path to `sessions.json` beside a private `host.key`. Confirm the sandbox ID. Optionally enter a Foundry account for [registration](#foundry). Run **Remote-AHP: Connect to Host...** and choose the imported name.
- For a multi-workspace map, enter an alias under **Connect to Host...**. Supply the host key in the password prompt. Choose once-only use or VS Code Secret Storage. The [editor settings](../extensions/vscode/docs/setup.md) also accept absolute paths to a map or a private credential file.

#### Standalone CLI

The standalone CLI reads the host key from redirected standard input. It has its [own Azure identity provider](#azure-authentication).

```sh
remote-ahp connect fix < "$HOME/.config/remote-ahp/fix.key"
remote-ahp connect fix --sessions-file /private/team/sessions.json < /private/team/fix.key
```

Use `--stdio` only with a private output pipe. Never paste keys or a complete credential-bearing URL into a terminal, chat, settings or logs.

### Direct server

Use a trusted WebSocket URL without credentials, query, or fragment. WSS is required outside loopback. A direct connection skips the session map, Microsoft sign-in and Azure Identity. It supports one authentication method per request. Use a named ACA entry for the two-credential handshake.

```sh
remote-ahp connect wss://agents.example.org/ahp
remote-ahp connect wss://agents.example.org/ahp --auth token < /private/host.key
remote-ahp connect wss://agents.example.org/ahp --auth bearer < /private/access.token
```

The `token` mode sets the `tkn` query field. The `bearer` mode sets the Authorization header. A direct bearer is a supplied secret. Restart with a current credential when it expires.

## Client integration

Each accepted local client gets a separate upstream WebSocket. The client performs AHP initialization, capability discovery, session handling and approval decisions. Preserve access controls on the local endpoint for its entire lifetime. The URL contains a random local credential.

```mermaid
sequenceDiagram
    participant L as Launcher
    participant B as Local bridge
    participant C as AHP client
    participant H as Agent Host
    L->>B: Start with a trusted destination
    B-->>L: Listening on loopback
    L-->>C: Deliver private endpoint via profile, pipe or file
    C->>B: Open WebSocket with local token
    B->>H: Authenticate and open upstream WebSocket
    C->>B: AHP initialize
    B->>H: Forward initialize
    H-->>B: Capabilities
    B-->>C: Forward capabilities
```

A listening bridge confirms local startup. A successful `initialize` response confirms that the client reached a compatible host.

### Private pipe

A parent process starts `remote-ahp connect NAME --stdio` with private pipes. Write the host key to stdin, close stdin and read one JSON line from stdout. The `url` field is the local WebSocket address. Do not send AHP messages down stdin or forward stdout to console logs. Stop the child after the last connection closes.

### Endpoint file

Use `--endpoint-file PATH` for a separately launched client. Choose a new filename in a user-only directory on a filesystem supporting hard links. On Windows restrict the directory ACL. The CLI publishes complete JSON with the same `url` field without overwriting an existing file. Normal shutdown removes the file. After a forced stop, delete the stale file and restart the bridge.

### VS Code Agents

The default CLI delivery mode, also selected by `--vscode`, creates a disposable profile and prints the launch command. Run it in a second terminal. The Marketplace extension opens Agents automatically. Select **Remote - AHP**, choose a remote folder and review tool permissions. Keep the original window or CLI process running.

### Copilot CLI

The [Copilot CLI example](../README.md#from-copilot-cli) uses Copilot as the local AHP client. The remote Agent Host supplies the agent. For this [experimental client mode](https://github.com/github/copilot-cli/issues/4877), the trailing `=` in `--ahp=` is intentional. Copilot reads the bridge URL from `COPILOT_AHP_URL`. Keep the variable scoped to that process and use a trusted terminal with shell tracing disabled.

In a loopback test, Copilot CLI 1.0.129 sent an AHP `initialize` request through the bridge to a mock host. Session creation, resume and model turns depend on the client and host versions. If the bridge restarts, launch the client again with the new endpoint.

## Session map

The default location is `~/.config/remote-ahp/sessions.json`. The CLI also accepts `--sessions-file PATH`. Imported assignments retain the original absolute path. This is an example of the multi-host format. Import accepts one entry per file.

```json
{
  "fix": {
    "sandbox_id": "10000000-0000-4000-8000-000000000001",
    "host": "fix.env.eastus2.azurecontainerapps.io",
    "ip": "10.20.1.4"
  },
  "demo": {
    "sandbox_id": "10000000-0000-4000-8000-000000000002",
    "host": "sample.eastus2.adcproxy.io",
    "network": "public"
  }
}
```

Use the exact hostname returned for the published port. Each entry has three fields. Duplicate aliases, sandbox IDs or hostnames invalidate the map. Private entries require a private IPv4 address and matching DNS. A public entry requires `"network":"public"` and exactly one label under `<region>.adcproxy.io`. For example, a West Europe assignment uses `<port-label>.westeurope.adcproxy.io`. The resolver never silently switches routes. Protect this file as internal metadata and keep the host key outside it.

## Azure authentication

| Client | Source of the ingress bearer | Source of the host key |
| --- | --- | --- |
| Integrated VS Code | Built-in Microsoft provider by default or [explicit Azure CLI selection](../extensions/vscode/docs/setup.md#azure-cli) | Imported secret, configured file, saved secret or password prompt |
| Standalone CLI | Azure Identity for JavaScript, by default `DefaultAzureCredential` | Redirected stdin |
| Embedded library | Caller's `accessToken` callback | Caller's `credential` callback |

The editor uses only the selected provider. See [client approval and consent](../extensions/vscode/docs/setup.md#can-tenant-wide-consent-enable-the-built-in-vs-code-client). The CLI's default provider chain can use locally configured developer credentials, including Azure CLI. The integrated editor does not run that chain. A sign-in check proves token acquisition only. A positive [upstream log event](architecture.md#where-to-look-when-a-connection-fails) is stronger evidence of port access.

## Reconnect and rotation

```mermaid
flowchart TB
    closed["Stop bridge and discard local URL"] --> new["Start bridge and validate destination"]
    new --> same{"Matches the saved assignment?"}
    same -->|Yes| key["Reuse saved host key"]
    same -->|No| stop["Stop and verify changes with the operator"]
    key --> launch["Read the new local URL"]
    launch --> auth["Open ACA connection with current Entra token"]
    auth --> inspect["Inspect session history before retrying work"]
```

This example follows a saved ACA assignment. The bridge never replays an interrupted command. See the [host token lifecycle](sandboxes.md#host-token-lifecycle) for the difference between a local token and a host key.

When you restart the bridge, the local URL changes. Have the client read the new URL. For [self-service sandboxes](sandboxes.md#host-token-lifecycle), export your work and recreate the sandbox to replace its host key. For other hosts, coordinate rotation with the operator. Deleting a local copy alone leaves the remote credential valid.

### VS Code example

1. Close Agents and run **Remote-AHP: Disconnect** in the original editor. This ends the local bridge. The sandbox continues running.
2. Run **Remote-AHP: Connect to Host...** again. Select the same workspace. The extension checks the saved assignment or map, reads the [saved host key](architecture.md#where-does-vs-code-look-for-the-key) and asks the selected provider for a valid Entra token each time it opens a connection to ACA. A sandbox created in the extension keeps its original provider and account. Azure CLI also checks the active subscription. Review any changed assignment before reconnecting.
3. To rotate, disconnect, run **Remote-AHP: Forget Saved Credential...** and reimport the operator's new assignment. The operator must also update the server credential. Forgetting a key locally cannot revoke a remote session. **Clear ACA Sign-in Preferences** restores the Microsoft default for future sandboxes and configured or imported hosts.

The Marketplace edition tries to delete its temporary settings file on disconnect. Stopping the bridge invalidates the local token. Other profile data, including chat history, may remain. Apply your organization's local data retention rules.

## Direct managed identity on an Azure VM

On a privately routed Azure VM, grant the intended user-assigned identity access to the sandbox port. Select its **client ID** explicitly for the CLI. Check the port policy for its principal object ID. These two identifiers serve different purposes.

```sh
remote-ahp connect fix --identity "$MANAGED_IDENTITY_CLIENT_ID" < /private/fix.key
```

A VM managed identity is separate from both the desktop public client application ID and any inference identity in the sandbox. Verify the identity and network route from the VM before relying on this path.

## Foundry

**Managed workspaces.** When the gateway supplies a [Foundry profile](managed-foundry.md), the extension registers that deployment on connect and reconnect. The platform chooses the account and either delegated developer access or a dedicated managed identity. If Microsoft requires another model sign-in, use **Connect Managed Foundry...** with the original account. Closing Git access leaves the Responses route available.

**Imported hosts and Direct workspaces.** Leave Foundry blank if the Agent Host already provides models. For the reference sandbox, supply the Foundry account name in the import dialog or use `--foundry-account NAME` with a named CLI connection. The [contributor](../packages/remote-ahp/src/registration.ts) negotiates AHP 1.2.0 and registers a Responses deployment with Copilot CLI. The default deployment is `gpt-5-nano`. To override it, use `--foundry-account NAME --foundry-deployment DEPLOYMENT` or set `model.deployment` in the [sandbox profile](workspace-profiles.md). Reuse the same model settings on reconnect. It accepts an empty host or exactly the same registration on reconnect. It rejects conflicting model sources. Keep the contributor connected.

The sandbox egress policy supplies the managed identity. No model key or user ingress bearer belongs in the model configuration.

## Troubleshooting

- **No agent appears.** Check that the bridge is running and has opened a remote connection. In VS Code, run **Remote-AHP: Show Connection Log** in the window that started the bridge.
- **A Microsoft sign-in fails.** Check tenant, approved public client, consent and Conditional Access. For [AADSTS65002](../extensions/vscode/docs/setup.md#can-tenant-wide-consent-enable-the-built-in-vs-code-client), choose Azure CLI if permitted or an approved client app. Retrying with a different host key cannot fix the Microsoft application configuration.
- **Private DNS mismatch.** Check the approved route, resolver and map from the actual workstation. Keep TLS validation enabled.
- **A turn was interrupted.** Inspect the remote session before retrying a command. The bridge does not replay completed or in-flight requests.

[Install and build](platforms.md) · [Architecture](architecture.md) · [Sandboxes](sandboxes.md)
