# Architecture

Start with [the OpenShell architecture](../infra/openshell/README.md#how-a-request-works) for new VS Code profiles. It shows who approves a workspace, how the supervisor sends model requests to Foundry, and how to attribute token usage to the developer.

[Open the animated walkthrough](https://zetomatoz.github.io/remote-ahp/) to compare ACA Managed and Direct Mode, trace a private Git request and try disconnecting during a Git grant. For a local copy, run `node docs/interactive/export.mts` with Node 24 and open `dist/remote-ahp-guide.html`. The simulation uses no Azure credentials.

[Why a bridge?](#why-a-bridge) · [Client integration](#integrating-an-ahp-client) · [Authentication](#authentication) · [Local token security](#local-token-security) · [VS Code example](#vs-code-example) · [Extension builds](#how-one-codebase-produces-two-extensions) · [Sandbox providers](#sandbox-providers) · [Managed Mode](#managed-mode) · [Direct Mode](#direct-mode) · [Private Azure Repos](#private-azure-repos-checkout) · [Private networking](#private-networking) · [C4 diagrams](#system-overview) · [Code walkthrough](#first-code-walkthrough)

## System overview

Remote AHP connects a local Agent Host Protocol (AHP) client to a reachable remote host. The client negotiates capabilities and handles approvals. The host runs the agent. The bridge authenticates the connection and forwards messages.

**VS Code example.** Imagine asking “Why is this test failing?” The agent proposes `node anonymous-get.mjs`. You approve it locally, the agent runs it against the remote checkout, and you see the assertion in the conversation. If the agent edits a file, look for that edit in the **remote** checkout. The bridge forwards messages and does no file synchronization.

### C4 level 1 · System context

Read the arrows as interactions. Blue marks the software in this repository. The client and Agent Host agree on protocol capabilities, sessions and tool approvals. Remote AHP handles the connection between them. The diagram shows a live session. [Sandbox provisioning](#sandbox-providers) happens before the first connection.

```mermaid
flowchart TB
    dev(["Developer<br/>Person"])
    client["AHP client<br/>IDE, CLI or custom application"]
    system["Remote AHP<br/>Local connection and authentication"]
    host["Agent Host and coding agent<br/>External system"]
    env["Remote development environment<br/>Checkout, tools and private services"]
    dev <-->|Requests work, reviews results and approves tools| client
    client <-->|AHP over a local WebSocket| system
    system <-->|AHP over a secure WebSocket| host
    host -->|Reads files and runs commands| env
    style system fill:#dbeafe,stroke:#2563eb,color:#172554
```

### C4 level 2 · Containers

This view covers ACA and existing hosts. The [OpenShell flow](../infra/openshell/README.md#how-a-request-works) separates developer access, credential renewal, the model request and usage reporting.

Here a C4 container is a running application or independently deployable unit. The blue boxes are software in this repository. Dashed arrows show setup. Solid arrows show the conversation. Follow **one** upstream route per launch.

```mermaid
flowchart TB
    subgraph local["Developer workstation"]
        bridge["VS Code extension host or Node CLI<br/>Contains the shared TypeScript bridge"]
        client["AHP client<br/>External application"]
        bridge -.->|Provides local endpoint| client
        client <-->|Loopback WebSocket| bridge
    end
    entra["Microsoft Entra ID<br/>External identity provider"]
    ingress["ACA ingress · public or private<br/>External access control"]
    host["Agent Host<br/>External AHP server"]
    operator["VS Code Sandboxes<br/>Shared orchestration and Azure adapters"]
    gateway["Platform gateway · APIM<br/>Provisioning and Git authorization"]
    sandbox["ACA sandbox<br/>Remote workspace"]
    operator -.->|Managed · request approved setup| gateway
    gateway -.->|Create with platform identity| sandbox
    operator -.->|Direct · create with developer identity| sandbox
    sandbox -.->|Start host| host
    operator -.->|Supply trusted assignment| bridge
    bridge -.->|Obtains ACA access token| entra
    bridge <-->|NAME via WSS| ingress
    ingress <-->|Forwards authorized connection| host
    bridge <-->|URL via direct WSS| host
    classDef owned fill:#dbeafe,stroke:#2563eb,color:#172554
    class bridge,operator owned
```

The [shared extension client](../extensions/vscode/src/client.ts) and [Node CLI](../packages/remote-ahp/src/cli.ts) import the same library. Follow [resolveHost](../packages/remote-ahp/src/target.ts) to see how a host is validated, [connect](../packages/remote-ahp/src/index.ts) to see how the listener works and [upstream](../packages/remote-ahp/src/transport.ts) to see how each connection obtains credentials.

| Decision | Options |
| --- | --- |
| How does the bridge reach the host? | `connect URL` goes directly to a server with anonymous, token or bearer authentication. `connect NAME` resolves an Azure Container Apps (ACA) sandbox from a session map. |
| How does the client find the bridge? | The CLI prepares a disposable VS Code profile by default. A launcher can read one JSON line with `--stdio`. An independently started client can read `--endpoint-file PATH`. |

The local URL contains a fresh secret. Keep it private. Only discovery uses the pipe or file. The conversation always uses WebSockets.

**On ACA, the bridge checks the local secret, ingress checks the Entra bearer and the sandbox listener checks the host key.** Inside the sandbox the listener uses a separate [internal token](#example-with-entra-protected-aca-ingress) to reach Agent Host. Private ACA also needs matching DNS and a route to TCP 443. A direct URL skips Azure Identity and the session map entirely.

### C4 level 3 · Components in the TypeScript bridge

```mermaid
flowchart TB
    vs["VS Code commands<br/>Session and Secret Storage"]
    cli["Node CLI<br/>stdin and Azure Identity"]
    subgraph core["Shared package · @remote-ahp/core"]
        target["target.ts<br/>Validate and resolve the destination"]
        bridge["index.ts<br/>Listener, lifecycle and forwarding"]
        transport["transport.ts<br/>DNS, TLS and WebSocket upgrade"]
        model["registration.ts<br/>Optional Foundry contributor"]
        profile["profile.ts<br/>Validate local endpoint"]
        target --> bridge
        bridge --> transport
        bridge -.-> model
        model -->|Dedicated connection| transport
        bridge -.->|Local URL| profile
    end
    profile -.->|Marketplace and default CLI| file["Temporary Agents profile"]
    profile -.->|Insiders VSIX| memory["Register host in memory"]
    vs -->|Host and credential callbacks| target
    cli -->|Host and credential callbacks| target
    client["AHP client"] <-->|Local token| bridge
    transport <-->|WSS| remote["Remote Agent Host"]
```

For ACA, the library requests a token for the ingress service through a callback supplied by the application. The standalone CLI loads Azure Identity on demand. In the [VS Code example](#vs-code-example), the extension imports the library directly and uses VS Code Microsoft sign-in or explicitly selected Azure CLI authentication. The extension runs the bridge in process. Only the Azure CLI option starts `az` for account and token requests.

## Why a bridge?

An **AHP client** is an IDE, command-line tool or application that speaks the [Agent Host Protocol](https://microsoft.github.io/agent-host-protocol/). The **Agent Host** runs agents and manages their sessions. Remote AHP helps the client open a connection to that host.

**Can your client connect directly?** Yes, if the workstation can reach the server and the client can satisfy every check required to open the WebSocket. A secure WebSocket (WSS) encrypts the connection. A gateway in front of the host can also require proof of the caller's identity.

The **WebSocket handshake** starts with an HTTP request asking the server to switch to WebSocket. If a gateway rejects that request, the client never gets to send its first AHP message. Remote AHP can make that request on the client's behalf and include the credentials the gateway and host expect.

```mermaid
flowchart TB
    question{"Can the workstation reach the endpoint?"}
    question -->|No| route["Arrange approved network access first"]
    question -->|Yes| auth{"Can the AHP client supply all credentials<br/>during the handshake?"}
    auth -->|Yes| native["Connect directly"]
    auth -->|No| supported{"Does Remote AHP support the handshake?"}
    supported -->|Yes| use["Use the local bridge"]
    supported -->|No| adapter["A different adapter or gateway is needed"]
    style use fill:#dbeafe,stroke:#2563eb,color:#172554
```

### Where does the bridge run?

The bridge runs on the client machine. It opens a **loopback** address on `127.0.0.1`, so the client can connect to a service on the same machine. For each local client connection, the bridge opens a separate connection to the selected remote host.

```mermaid
flowchart TB
    subgraph local["Client machine"]
        client["AHP client"]
        bridge["Remote AHP bridge"]
        provider["Credential provider"]
        client <-->|Local WebSocket| bridge
        bridge -->|Request credentials| provider
    end
    bridge <-->|WSS| gateway["Gateway, if required"]
    gateway <-->|Authorized connection| host["Agent Host"]
    bridge <-->|WSS without a gateway| host
```

The diagram shows two alternative routes. The bridge uses the route you select. If the handshake fails, the bridge stops that connection attempt. It never retries against a different destination.

<a id="integrating-an-editor"></a>

## Integrating an AHP client

Choose how to run the [shared TypeScript library](../packages/remote-ahp/src/index.ts). The application running it supplies credentials, gives the client a private local WebSocket URL and stops the bridge when the session ends.

| Integration | How the client gets the local URL | Who supplies credentials |
| --- | --- | --- |
| [Embed the library](../packages/remote-ahp/#embed-the-library) in a Node.js application | Read `url` from the result of `connect()` | The application supplies `credential` for a server secret and `accessToken` for Azure ingress |
| Launch the [Node.js CLI](../packages/remote-ahp/src/cli.ts) as a child process | Read one JSON line from a [private pipe](connect.md#private-pipe) with `--stdio` | The parent supplies the server secret on stdin when required. The CLI uses Azure Identity for Azure ingress. |
| Run the CLI separately | Read a new [private endpoint file](connect.md#endpoint-file) created with `--endpoint-file PATH` | The operator supplies the secret on redirected stdin when required. The CLI handles Azure sign-in. |

For example, a JVM application can launch the CLI without a shell, read the URL from the pipe, then use its own WebSocket library to connect. Only the URL travels back through the pipe. The conversation travels over the WebSocket.

The client and host negotiate the AHP version and capabilities. The client handles session selection and tool approval prompts. A client that speaks a different protocol needs a translator. The bridge forwards AHP messages unchanged.

## Which connection path do I need?

The client integration and the remote destination are independent choices. The commands below show how the CLI selects a destination. Even `connect URL` starts a local bridge. In that mode the bridge goes straight to the server without looking up an Azure workspace.

| Destination | CLI example | Requirements |
| --- | --- | --- |
| Direct AHP server | `remote-ahp connect wss://host/path` | Network access and the server's chosen authentication mode |
| Private Azure Container Apps (ACA) sandbox | `remote-ahp connect fix` | Approved private route, matching DNS, Microsoft Entra access and the host key |
| Public ACA demo in East US 2 | `remote-ahp connect demo` | WSS access to regional ingress, Entra access and the host key |

### Supported destinations

The [resolver](../packages/remote-ahp/src/target.ts) selects the upstream before calling the credential provider. The [transport](../packages/remote-ahp/src/transport.ts) keeps TLS hostname verification enabled and disables redirects. It creates its own HTTP agents. Environments that require a forward proxy need separate validation.

- A direct URL permits anonymous access, a `tkn` query token or a bearer header. Plain WS is limited to loopback. No Azure SDK or map is required.
- A private named entry accepts an environment hostname under `azurecontainerapps.io` with a private IPv4 address. The bridge verifies every DNS answer and pins the connection to the assigned IP.
- Public ACA assignments require `"network":"public"` and exactly one DNS label under `<region>.adcproxy.io`. The disposable demo uses East US 2. The self-service adapter uses the selected group's region. Both ACA routes use Entra and the host key. A failed private route never falls back to public access.

A server that requires a proprietary tunnel, a client TLS certificate or a custom handshake needs additional integration. Check [the connection guide](connect.md) for client and server options.

## Authentication

The local and remote connections have separate credentials. Each time the bridge starts, it generates a **local token** and includes it in the URL it gives the client. The bridge checks this token locally. It never forwards it to the remote host.

The remote credentials depend on the deployment. A direct server might accept a single key. In the ACA deployment below, the bridge must pass two remote checks in one request.

### Local token security

**The bridge checks possession of the token. It cannot tell which application presented it.** The [listener](../packages/remote-ahp/src/index.ts) accepts connections on `127.0.0.1` and checks a random 256-bit token on each local WebSocket request. Knowing the port number alone is insufficient.

Anyone who can reach the listener and read the complete local URL can open another connection while that bridge is running. On ACA the bridge supplies the remote credentials for that connection. The other application could therefore act as an AHP client with the developer's access without ever learning the Entra token or the Agent Host key. The remote host's permissions still apply.

Treat the local URL as a secret. A client embedding the library can keep it in memory. A client launching the CLI can read it through a [private pipe](connect.md#private-pipe). The endpoint file and the [temporary VS Code profile](#where-the-local-token-is-exposed) both put a readable copy on the filesystem.

### Example with Entra-protected ACA ingress

**Ingress** is the gateway in front of the sandbox port. It checks who can reach the port. Inside the sandbox a small listener checks a separate host key and opens a new connection to Agent Host. The host runs on the platform image in [Managed Mode](#managed-mode) and in a Docker container in [Direct Mode](#direct-mode). A direct AHP deployment can use its own authentication design.

| Credential | Who checks it? | Where does it come from? |
| --- | --- | --- |
| Local token | The bridge on the workstation | The bridge generates one each time it starts. It expires with that bridge. |
| Entra access token | ACA ingress | The bridge asks the selected identity provider for a valid token each time it opens a remote WebSocket. |
| Host key | [Sandbox listener](../packages/aca-provisioning/src/ingress.ts) | The [provisioner](#who-creates-the-host-key) gives the client the key and the listener a SHA-256 verifier. The client can reuse the key for this sandbox. |
| Internal connection token | Agent Host | The sandbox generates a separate random value at startup. Only the listener and Agent Host need it. There is nothing extra for a developer to enter. |

```mermaid
sequenceDiagram
    participant Client as AHP client
    participant Bridge as remote-ahp
    participant SDK as Identity provider
    participant ACA as ACA ingress
    participant Gate as Sandbox listener
    participant Host as Agent Host
    Client->>Bridge: Local WebSocket and loopback token
    Bridge->>SDK: Request ingress access token
    SDK-->>Bridge: Current access token
    Bridge->>ACA: One WSS handshake with Entra token and host key
    ACA->>ACA: Authorize tenant and principal
    ACA->>Gate: Forward authorized upgrade
    Gate->>Gate: Check digest of host key
    Gate->>Host: New upgrade with internal token
    Host-->>Gate: Accept internal connection
    Gate-->>ACA: Accept upgrade
    ACA-->>Bridge: WebSocket established
    Client->>Bridge: AHP initialize
    Bridge->>Host: Forward through established connection
```

The bridge requests `https://auth.adcproxy.io/.default` for ACA. This scope identifies the service that will check the token. The network connection goes to the sandbox hostname from the [session map](connect.md#session-map). A direct URL cannot change the ACA token audience.

### What travels on the wire?

In the ACA example, the [transport](../packages/remote-ahp/src/transport.ts) puts the Entra token in the `Authorization` header and the host key in the `tkn` query parameter. Both travel inside TLS. These placeholders show part of the handshake.

```http
GET /?tkn=<host-key> HTTP/1.1
Host: <sandbox-port-hostname>
Authorization: Bearer <entra-access-token>
Connection: Upgrade
Upgrade: websocket
```

[ACA ingress](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth) checks the bearer and removes it before forwarding the request. The [listener](../packages/aca-provisioning/src/ingress.ts) hashes the presented `tkn` and compares it with the verifier using a constant-time comparison. It constructs a fresh upgrade for the container. It discards the original URL, cookies and authorization headers. Either layer can reject the connection. A new token cannot change the identity of an already open socket.

Keep remote credentials and complete request URLs out of logs, command arguments and settings. The request URL can expose the host key even when the network connection is encrypted.

## VS Code example

### Why the native connection needs help with ACA

In **VS Code desktop 1.151.1**, the built-in Agent Host connection accepts a WSS address and adds the configured connection token as `tkn`. The `chat.remoteAgentHosts` address configuration has no way to request an Entra token and add an `Authorization` header. Signing in to VS Code alone leaves the header missing.

This limitation applies to that VS Code connection method. Another AHP client that can supply both credentials during the handshake can connect to the same ACA port directly, provided it has the required network access.

### How one codebase produces two extensions

Both editions live in [`extensions/vscode`](../extensions/vscode/). The two entry points call `activateClient` in [`src/client.ts`](../extensions/vscode/src/client.ts) for commands, the choice of sign-in provider, saved credentials and Sandboxes. The client uses [`@remote-ahp/core`](../packages/remote-ahp/) for the bridge. The entry point determines how Agents receives the local address and token.

```mermaid
flowchart TB
    shared("Shared TypeScript project · extensions/vscode<br/>client.ts + @remote-ahp/core")
    shared --> stable["extension.ts<br/>Temporary Agents profile"]
    shared --> insiders["insiders.ts<br/>In-memory registration"]
    stable -->|build.cts| stableJS["out/extension.js"]
    insiders -->|build.cts| insidersJS["out/insiders.js"]
    stableJS -->|package.cts| stableVSIX["Stable VSIX<br/>zetomatoz.remote-ahp"]
    insidersJS -->|package.cts| insidersVSIX["Insiders VSIX<br/>zetomatoz.remote-ahp-insiders"]
    stableVSIX -->|vscode-vX.Y.Z| marketplace(["VS Code Marketplace"])
    insidersVSIX -->|vscode-insiders-vX.Y.Z| github(["GitHub prerelease"])
    classDef common fill:#f1f5f9,stroke:#64748b,color:#0f172a
    classDef stablePath fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
    classDef insidersPath fill:#ccfbf1,stroke:#0d9488,color:#134e4a
    class shared common
    class stable,stableJS,stableVSIX,marketplace stablePath
    class insiders,insidersJS,insidersVSIX,github insidersPath
```

<!-- When changing this diagram, export this Mermaid block to ../extensions/vscode/media/extension-editions.png for the Marketplace README. -->

1. **Build.** Run `npm --prefix extensions/vscode run package` from the repository root [after setup](../extensions/vscode/docs/setup.md#build-from-source). [`build.cts`](../extensions/vscode/build.cts) bundles [`extension.ts`](../extensions/vscode/src/extension.ts) and [`insiders.ts`](../extensions/vscode/src/insiders.ts) separately. Both packages include the same lightweight provider registry at `out/registry.js`. The ACA and Managed adapters load separately on demand.
2. **Package.** [`package.cts`](../extensions/vscode/package.cts) uses [`package.json`](../extensions/vscode/package.json) for stable and derives the Insiders manifest with its own ID, command prefix and `remoteAgentHost` proposal. It places the selected bundle at `out/extension.js` inside each VSIX and uses [`README.md`](../extensions/vscode/README.md) for stable or [`docs/insiders.md`](../extensions/vscode/docs/insiders.md) for Insiders.
3. **Distribute.** [Desktop clients CI](../.github/workflows/clients.yml) tests both packages. The [Marketplace workflow](../.github/workflows/marketplace.yml) publishes `dist/remote-ahp-X.Y.Z.vsix`. The [Insiders workflow](../.github/workflows/insiders.yml) attaches `dist/remote-ahp-insiders-X.Y.Z.vsix` to a GitHub prerelease. Each workflow verifies the selected package against its release tag.

**Why separate releases?** Microsoft [advises against publishing extensions that use proposed APIs on the Marketplace](https://code.visualstudio.com/api/advanced-topics/using-proposed-api#sharing-extensions-using-the-proposed-api). Only the Insiders package includes [in-memory registration](#can-vs-code-agents-keep-the-token-out-of-settings), which requires an explicit opt-in.

### Which window does what?

Each edition has a separate extension ID, so it owns its own saved assignments and secrets.

**Marketplace edition.** The [stable entry point](../extensions/vscode/src/extension.ts) starts the bridge in the original editor window. It launches Agents with a temporary profile so the AHP client can discover the local bridge without changing the developer's regular editor settings. The separate window is the chat interface for the same remote workspace. Keep the original window open. Closing or reloading it stops the bridge, even if the remote sandbox is still running.

```mermaid
flowchart TB
    subgraph original["Original VS Code window"]
        bridge["Remote AHP extension and bridge"]
        secrets["VS Code Secret Storage"]
        microsoft["Selected provider<br/>VS Code or Azure CLI"]
        secrets -->|Saved host key| bridge
        microsoft -->|Entra access token| bridge
    end
    agents["Agents window"] <-->|Local WebSocket with temporary token| bridge
    bridge <-->|WSS with Entra token and host key| aca["ACA ingress"]
    aca <-->|Request with host key| gate["Sandbox listener"]
    gate <-->|Internal token| server["Agent Host"]
```

The [Insiders edition](../extensions/vscode/docs/insiders.md#install-and-connect) runs the extension, bridge and AHP client in the same Agents window. Its extension host owns the [in-memory registration](#can-vs-code-agents-keep-the-token-out-of-settings). Disconnect, reload or closing this window ends the local bridge.

### Which application requests an Entra token?

**VS Code example.** Both editions run the same bridge. For an ACA destination, the extension chooses exactly one credential provider. The choice changes who requests the Entra token. The port policy, the host key and the local token work the same way with either provider.

```mermaid
flowchart TB
    select{"ACA sign-in for this connection"}
    select -->|Default| editor["VS Code Microsoft Authentication<br/>Built-in client or approved public client"]
    select -->|Explicit choice| cli["Local Azure CLI<br/>Signed-in user and subscription"]
    editor --> entra["Microsoft Entra ID<br/>Checks the client and user"]
    cli --> entra
    entra -->|Ingress access token| bridge["Remote AHP bridge"]
    storage["VS Code Secret Storage"] -->|Agent Host key| bridge
    bridge -->|WebSocket upgrade| ingress["ACA ingress validates the user"]
    ingress -->|Forwards the host key| gate["Sandbox listener validates the key"]
    gate -->|Internal token| host["Agent Host"]
```

| Choice | What happens before connecting | What happens on each WebSocket upgrade |
| --- | --- | --- |
| [VS Code Microsoft sign-in](../extensions/vscode/src/authentication.ts) | The extension asks for a [Microsoft session](https://code.visualstudio.com/api/references/vscode-api#authentication), optionally with an approved client ID. | It silently requests a current token for the same account. Losing the session stops the bridge. |
| [Azure CLI](../extensions/vscode/src/azureCli.ts) | The extension checks the active Azure public cloud user, tenant and subscription against the saved selection. | It requests an ingress token through `az account get-access-token` for that subscription and checks the active account before and after issuance. A mismatch stops the connection. |

**Why can Azure CLI work when the built-in Microsoft client fails?** Entra checks the application as well as the user. Microsoft owns both clients, but each has a different application ID. If the API requires Microsoft to preauthorize the VS Code client, [tenant-wide consent cannot substitute for that approval](../extensions/vscode/docs/setup.md#can-tenant-wide-consent-enable-the-built-in-vs-code-client). Azure CLI uses its own registered application. Both paths remain subject to organizational policy.

For sandboxes the provider and account are saved at creation. For configured and imported hosts the profile preference applies when the bridge starts. The extension never retries with another provider. Azure CLI manages its own sign-in cache. Remote AHP does not save the returned access tokens. The optional [standalone Remote AHP CLI](connect.md#azure-authentication) has a separate credential policy.

### Why reconnect works after deleting `host.key`

Suppose you imported the ACA workspace named `demo`. The file `sessions.json` tells the extension **where to connect**. VS Code Secret Storage keeps **the host key** for that destination.

1. **Import once.** You confirm the sandbox ID. The [import command](../extensions/vscode/src/importWorkspace.ts) copies the key from `host.key` into Secret Storage. After VS Code confirms the import, press Return in the demo launcher to remove the local key file. Keep `sessions.json` in place. The sandbox listener keeps the verifier.
2. **Select the workspace.** When you choose `demo`, the extension checks the sandbox ID, hostname and any private IP against the imported assignment. A changed destination cannot use the saved key.
3. **Check the account.** The extension verifies the selected sign-in method and then reads the saved host key. Your Microsoft account proves who you are to ACA. The host key proves you have the secret assigned to this sandbox.
4. **Agents connects locally.** The Marketplace edition writes the bridge's local address and temporary token to a [separate settings file](../packages/remote-ahp/src/profile.ts). The Insiders edition registers them in memory. The Agents client needs neither the remote host key nor the Entra token to reach the bridge.
5. **The bridge connects to ACA.** For every new remote WebSocket, the extension requests a current Entra token through the selected provider. The bridge sends that token and the saved host key together.

**What changes when you disconnect?** Both editions stop the bridge, invalidating its local token. The Marketplace edition tries to remove the temporary settings file. Insiders disposes the registration. The host key stays in Secret Storage. Select `demo` again in the same edition to start a new bridge with a new local token and the same host key.

**What if you sign out?** The Microsoft provider can notify the extension immediately. Azure CLI has no equivalent event. Logging out of the CLI can leave an existing socket open until disconnect. The next account check or token request detects the change. Disconnect explicitly, then restore the original account and subscription to reconnect. The saved host key remains available.

### Where does VS Code look for the key?

| How you selected the host | How the integrated extension finds its key |
| --- | --- |
| Created with Sandboxes | Validates the saved assignment, checks the original sign-in provider and account and reads its destination-specific secret. No local assignment file is required. |
| Imported ACA workspace | Reads Secret Storage for the verified destination. If the saved key is missing, reimport the assignment. |
| Manually configured host with `credentialFile` | Reads that file on every bridge launch. If the file is missing or invalid, the connection fails. |
| Manually entered or configured host without a key file | Looks in Secret Storage. If no key is saved, it prompts you to supply one and lets you choose whether to save it. |

If you set `remoteAhp.executable` or `remoteAhpInsiders.executable`, that edition launches an external CLI over private pipes. The extension supplies the required host key from a file or prompt, and the CLI handles Azure authentication. The edition still determines how Agents receives the local token. Clear the override to use imported assignments and either integrated sign-in method.

### Where the local token is exposed

**An application that can read the temporary profile can use the bridge while it runs.** The [profile writer](../packages/remote-ahp/src/profile.ts) saves the local address and plaintext `connectionToken` in `User/settings.json` under `chat.remoteAgentHosts`. The [Marketplace edition](../extensions/vscode/src/extension.ts) and the [CLI's default VS Code mode](../packages/remote-ahp/src/cli.ts) both use this file. The separate Agents window reads it to discover the bridge.

The writer requests `0700` for the `User` directory and `0600` for the file. On [macOS](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemDetails/FileSystemDetails.html), these permissions normally exclude other users, but another unrestricted application running as you can read the file. On Windows, check the directory and file access control lists because [Node's Unix mode bits](https://nodejs.org/docs/latest-v24.x/api/fs.html#file-modes) do not provide the same guarantees.

Removing the original `host.key` after import has no effect on the local token.

### Can VS Code Agents keep the token out of settings?

**Yes, with the experimental [Insiders VSIX](../extensions/vscode/docs/insiders.md#install-and-connect) and explicit API access.** The [Insiders entry point](../extensions/vscode/src/insiders.ts) passes a name, an address without credentials and a separate `connectionToken` to [`vscode.chat.registerRemoteAgentHost`](https://github.com/microsoft/vscode/pull/348728). The operating system can still write memory to swap or crash dumps.

```mermaid
flowchart TB
    subgraph current["Marketplace edition"]
        original["Original window runs bridge"] -->|Writes local address and token| file["Temporary settings.json"]
        file -->|Read at startup| agents["Agents window"]
        agents -->|Local WebSocket| original
    end
    subgraph proposed["Insiders VSIX with proposed API access"]
        local["Extension runs bridge inside Agents"] -->|Registers address and token| registry["In-memory host registry"]
        registry --> client["Agents client in the same window"]
        client -->|Local WebSocket| local
    end
```

**The registration belongs to one window.** Insiders checks [`workspace.isAgentManaged`](https://code.visualstudio.com/updates/v1_150) before prompting. It requires Agents, remote host support and manual approval settings. The extension leaves the user's settings untouched. A missing API or failed registration ends the attempt. The Insiders bundle excludes the profile writer and the separate window launcher.

**Reconnection creates a new registration.** The extension unregisters the host on disconnect, detected sign-in loss or deactivation. Reconnecting generates a fresh local token. [VS Code tracks sessions by address](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.remoteAgentHost.d.ts), so a change of port can affect whether the same conversation reappears. The bridge never submits an earlier turn again.

### Choosing a mitigation

| Requirement | Practical choice | Remaining limitation |
| --- | --- | --- |
| Reduce exposure with the Marketplace edition | Use a trusted workstation, restrict profile access, and run **Disconnect** as soon as work ends. Clean up stale test profiles after crashes. | Closing only the Agents window may leave the bridge running. Deleting a file cannot revoke a token already copied. |
| Forbid local token files | Use the Insiders VSIX if your organization permits the proposal, or a client that accepts the URL in memory or over a private pipe. | The Marketplace edition still writes the file even when installed in Insiders. Process memory can reach swap or crash dumps. Avoid command arguments, environment variables and clipboard history. |
| Keep profile files off persistent storage | A managed launcher could use a private memory-backed filesystem with swap and backups addressed by policy. For example, Linux [tmpfs](https://docs.kernel.org/filesystems/tmpfs.html) can use swap by default. | The file remains readable to applications with the same file access. This option needs platform validation. |
| Protect against untrusted applications running as the same user | Isolate the client and bridge together in a dedicated OS account or managed VM with restricted application access. | In-memory registration removes the settings-file exposure. It still uses a bearer token on loopback and provides no proof of the calling application's identity. |

Keep the local token check. Removing it would let any application that can reach the port use the bridge. A single-use token would require a way to deliver a fresh token for each retry and additional connection.

## Before the first connection

The operator prepares a running Agent Host, makes it reachable and gives the developer the destination and any required secrets. One person can perform both roles. Starting a bridge assumes the remote host is ready.

### Who owns provisioning?

**Connect** uses an existing assignment. The standalone CLI and [bridge library](../packages/remote-ahp/) connect to prepared hosts without loading provisioning code. A direct WSS URL can point at a host outside Azure. That connection option is independent of Direct Mode.

In VS Code, both editions share the [Sandboxes command](../extensions/vscode/src/sandboxes.ts). For OpenShell, the platform provisions one workspace per authorized developer. On ACA, the editor asks for approval, tracks progress and cancellation, saves the verified host key in Secret Storage and records the assigned destination. The saved provider and identity govern reconnect, recovery and deletion. Switching the creation default leaves those records intact.

### Sandbox providers

**OpenShell** is the default for a new profile in this checkout. The [operator guide](../infra/openshell/README.md) describes the AKS installation. The editor uses Microsoft sign-in for the provisioning endpoint and for each WebSocket connection. One shared inference identity stays on the platform. The OpenShell supervisor adds the Foundry bearer outside the guest and attributes Copilot telemetry to the sandbox.

**Managed** and **Direct** are the two ACA provisioning modes. They decide who creates the sandbox and controls access. Azure is the first adapter for both. In Managed Mode your platform’s Azure API Management (APIM) gateway calls Azure Container Apps (ACA). In Direct Mode the editor calls ACA with your permissions. **Both create an ACA sandbox.** The microVM is how ACA isolates that sandbox. No separate Azure Virtual Machine resource is needed.

```mermaid
flowchart TB
    create["New workspace"] --> choose{"Who can create it?"}
    choose -->|"OpenShell · default"| personal["Sign in and approve initial creation"]
    personal --> session["Connect to the assigned workspace"]
    choose -->|"ACA Managed"| managed["Platform gateway<br/>checks identity and sets the plan"]
    managed --> access["Authorize the developer’s<br/>personal Git connection"]
    access --> platform["Platform creates the sandbox<br/>Git clones during a short grant"]
    choose -->|"Direct · explicit choice"| direct["Developer reviews a project<br/>and manages the sandbox"]
    direct --> own["Developer creates the sandbox<br/>and stages the checkout"]
    platform --> verify["Verify access and save the assignment"]
    own --> verify
    verify --> bridge["Connect by name<br/>Same bridge in either mode"]
```

**Selection in VS Code.** An existing ACA gateway with no OpenShell setting retains Managed Mode. Explicit choices are preserved. With neither a gateway nor an explicit mode configured, the developer can opt into Direct for one setup if allowed. An explicit Managed preference requires a gateway. Invalid configuration, failed sign-in, denial, cancellation or an unavailable gateway stops setup. No automatic retry uses different permissions. See [settings and 0.11.x migration](../extensions/vscode/docs/sandboxes.md#how-the-mode-is-selected).

**Provider development in this checkout.** A trusted provider can select an empty workspace from a verified profile. The [empty plan](../packages/sandboxes/README.md#choosing-checkout-from-an-approved-profile) needs only the gateway and sandbox lifecycle. The picker omits Git actions for that workspace. Approval, ownership checks, recovery and host key verification still apply. The ACA Managed flow above continues to require Git. Only tests register the local example provider.

The [shared TypeScript library](../packages/sandboxes/src/index.ts) separates four responsibilities for Managed Mode. The [Azure adapter](../packages/aca-provisioning/src/managed.ts) implements them together. They are code interfaces, so adopting them requires no additional Remote AHP service.

| Interface | Responsibility | Azure Managed implementation |
| --- | --- | --- |
| `ProvisioningGateway` | Identify the caller and return the approved plan | APIM checks the delegated identity and returns the allowed image, group and repository. |
| `CredentialProvider` | Check each required personal connection and handle consent | APIM Credential Manager renews the Azure DevOps connection and, when configured, a separate connection for delegated inference. The editor sees status and consent instructions. |
| `SandboxProvider` | Create, wait for readiness, check out the repository when required, start the host and remove the sandbox | APIM uses its system identity to operate on a dedicated ACA group. |
| `EgressProvider` | Open and close a bounded repository grant for Git plans | The ACA proxy calls the APIM webhook before attaching a token to an allowed Git request. |

**How do the parts fit together?** The Azure adapter’s `azureManagedProviders` factory supplies the four implementations to `ManagedProvisioner`. The shared provisioner verifies the approved plan and connection, saves a recovery checkpoint before creation and records the returned sandbox ID. It opens read access only for checkout, closes it before starting Agent Host and saves the key only after verification. Failure triggers cleanup. An unresolved create retains the recovery record for reconciliation.

**What would changing providers involve?** A team could keep ACA and replace credential management by implementing the connection and consent contract and updating the trusted egress service to use the replacement. It must still verify that the connection belongs to this sandbox’s owner and deny access when verification fails. Adding a different sandbox platform also requires a trusted client adapter, destination checks and support for its authentication handshake. Both VS Code editions use a [registry of bundled adapters](../extensions/vscode/src/sandboxAdapters.ts) that loads implementation code on demand. Azure is the only platform shipped in 0.13.0. A project file cannot load a provider or redirect credentials.

### Managed Mode

**Compatibility with 0.11.x.** The adapter recognizes saved provider ID `enterprise` as `managed`. [Existing keybindings](../extensions/vscode/src/client.ts) that invoke `enterpriseGit` still work. Use `managedGit` for new bindings. The Azure gateway route stays `/enterprise`.

The [Managed deployment on Azure](enterprise.md) gives a platform team control over a shared ACA group. In this example VS Code uses the same bridge and reconnect path as Direct Mode. APIM handles provisioning and Git authorization. The developer can use the assigned Agent Host without group-wide management access.

```mermaid
flowchart TB
    editor["VS Code · either edition"] -->|"Delegated provisioning token"| api["Platform APIM"]
    api -->|"System identity · create and label"| vm["ACA sandbox · private image"]
    vm -->|"Clone approved repository as acadev"| checkout["/workspace"]
    checkout -->|"Close Git access"| start["Start Agent Host on loopback"]
    start --> gate["Gate on port 8080 · verify host key"]
    bridge["Client bridge"] -->|"WSS · developer identity and key"| ingress["ACA ingress · check owner"]
    ingress --> gate
```

**Why can't another developer claim my sandbox?** The gateway obtains the tenant and object ID from a validated user token. It records the owner when it creates the sandbox and checks the record before granting access or deleting it. The labels are trustworthy only because developers cannot write to the group. A developer with direct management rights could bypass that boundary. Keep Direct and Managed groups separate.

**How does Git run after the laptop disconnects?** During a short grant the ACA egress proxy asks an [APIM webhook](../infra/enterprise/policies/webhook.xml) to authorize each matching HTTP request. The webhook checks the live grant and verifies that the Credential Manager connection belongs to the owner. The proxy injects the delegated bearer on the way to Azure Repos. Repository bytes flow directly through ACA. The guest gets no reusable token, but any process there can use the allowed access until expiry or revocation. The [operator guide](enterprise.md#how-it-works) explains refresh and offboarding.

**Where is the dev container?** The prebuilt Managed image runs the tools directly in the sandbox. Direct Mode adds the Docker container and project discovery. Both modes can use the same [model registration](connect.md#foundry). The choice of provisioning mode does not change the [local loopback token](#where-the-local-token-is-exposed) or the [Insiders registration option](#can-vs-code-agents-keep-the-token-out-of-settings).

#### Copilot CLI and Foundry in Managed Mode

Starting with **0.13.0**, either VS Code edition can register the approved model with Agent Host. The platform can offer Git alone, [delegated inference](delegated-inference.md) as the developer, or a [dedicated managed identity](managed-foundry.md#dedicated-managed-identities) for each approved owner.

**Example with delegated inference on Azure.** The developer signs in to Microsoft for model access separately from Git. When Copilot CLI sends a prompt, ACA asks the platform for permission. The prompt and response travel between the sandbox and Foundry through ACA. APIM receives the sandbox ID and destination and returns a decision to the proxy.

```mermaid
flowchart TB
    editor["VS Code · either edition"] -->|"Register approved model on connect and reconnect"| host["Agent Host"]
    host --> cli["Copilot CLI in the sandbox"]
    cli -->|"Responses POST"| proxy["ACA egress proxy"]
    proxy -.->|"1 · Identify sandbox and destination"| apim["APIM checks live owner, image and egress policy"]
    apim -->|"2 · Get current platform token"| cm["Credential Manager · personal Foundry connection"]
    cm -->|"3 · APIM verifies tenant, client, scope and owner"| exchange["Entra on-behalf-of exchange"]
    exchange -.->|"4 · APIM instructs ACA to replace credentials"| proxy
    proxy -->|"5 · Forward request with developer token"| model["Foundry"]
    model -->|"Developer object ID and token counts when available"| logs["Azure Monitor"]
```

**What happens after expiry?** Before forwarding an interactive turn in a delegated workspace, the bundled bridge waits for a [credential check](delegated-inference.md#checking-credentials-before-a-turn) supplied by the editor. This gives the platform time to renew the developer’s connection before the ten-second ACA webhook begins. Only the status check and token exchange can retry. A model request is never replayed by the bridge. Autonomous requests during a long-running turn have no editor preflight.

**What changes with managed identity?** ACA obtains the assigned workload token directly. There is no model sign-in or model webhook. The Git webhook remains independent in both cases. Closing Git access leaves model access available to **every process in the sandbox**. The egress rule checks the account, method and path. The deployment name is in the body, so limit the models the identity can call on that account.

**Can we see usage by developer?** The [delegated report](delegated-usage.md) groups diagnostics by the developer’s Entra object ID and deployment. The [managed identity report](managed-foundry.md#report-token-usage-by-developer) maps each workload principal back to a sandbox owner. Both can include autonomous requests. Neither identifies who typed a prompt. Preserve incomplete and unattributed rows.

### Direct Mode

The [Direct adapter](../extensions/vscode/src/sandboxes/aca.ts) lets the developer choose and manage a workspace in an existing sandbox group. The editor uses the selected [sign-in provider](#which-application-requests-an-entra-token) and the same [provisioning library](../packages/aca-provisioning/) as the demo.

```mermaid
flowchart TB
    create["Sandboxes · Create"] --> picker["Provider registry"]
    picker --> aca["ACA adapter"]
    aca --> source["Resolve a folder snapshot or Git commit<br/>Read optional project and Dev Container files"]
    source --> inspect["Verify signed-in developer and existing group"]
    inspect --> consent["Review exposure, cost and lifetime"]
    consent -->|Approve| provision["Provision Agent Host in a new sandbox"]
    provision -.->|Label before creation, then sandbox ID| recovery["Local recovery record"]
    provision --> verified["Verify effective Entra port policy"]
    verified -->|Host key| secrets["VS Code Secret Storage"]
    secrets -->|Key saved| ready["Publish named connection"]
    ready --> connect["Connect to Host"]
    recovery -.->|Separate confirmation| remove["Delete matching sandbox"]
```

**What changes on reconnect?** Setup obtains Microsoft Graph access to identify the developer, reads the group through Azure Resource Manager and requests a separate sandbox management token. Reconnecting needs the ingress session and saved key only. VS Code Microsoft sign-in selects the saved account and silently requests a current token for each upstream connection. Azure CLI checks the selected account and requests an ingress token for that connection. Neither path requests Azure DevOps access again. The extension validates the stored destination through the same resolver used by file imports. A changed account or destination stops the attempt. The [setup guide](../extensions/vscode/docs/setup.md#sandboxes) covers the required scopes and network choices.

**What does the project control?** The [project reader](../packages/aca-provisioning/src/project.ts) accepts a selected folder, an Azure Repos or public GitHub HTTPS URL, or [remote-ahp.yaml](workspace-profiles.md). It finds the developer container inside the chosen source. A local selection holds the actual bytes in memory until approval. Git resolves the revision and reads configuration at that commit, then fetches the same revision inside the sandbox. The [ACA manifest adapter](../packages/aca-provisioning/src/manifest.ts) interprets `sandbox.aca` as a native per-sandbox manifest. Separate `ai` settings select the supported harness and model. They grant no identity or network access by themselves.

**Why is there no region setting?** The platform team provisions the group first. The adapter reads the group's location from Azure Resource Manager, derives the SDK endpoint and checks the management endpoint if Azure supplies one. It checks that the published port belongs to the same region and records the region for later removal. Reconnect uses the verified host. Older recovery records without a region retain East US 2. No project can replace the management URL, approved private IP, identity or group.

### Private Azure Repos checkout

**Direct Mode in VS Code with ACA, introduced in 0.10.0.** A developer can start with an HTTPS URL and no local clone. The workstation must be able to reach Azure DevOps. It relays repository data in memory, so the transfer uses workstation bandwidth. Git creates the checkout in the developer container. The [older JSON managed-identity integration](workspace-profiles.md#azure-repos-and-azure-artifacts) is a separate choice for deployments that need continuing repository access.

```mermaid
flowchart TB
    developer["Developer selects an HTTPS URL"] --> read["Confirm repository and account"]
    read --> editor["Provisioning adapter on the workstation"]
    editor -->|Azure DevOps bearer over HTTPS| repos["dev.azure.com · one repository"]
    repos -->|Revision and project files| preview["Review commit, commands, group and cost"]
    preview -->|Create| vm["ACA sandbox · ingress still closed"]
    vm --> git["Git in the developer container"]
    git -->|Shallow fetch of the reviewed commit| relay["Temporary local listener in the container"]
    relay <-->|Git data over ACA exec| host["Workstation forwards only Git reads"]
    host <-->|Authenticated HTTPS| source["Same Azure Repos repository"]
    git --> verified["Verify commit and close transfer before setup"]
    verified --> setup["Run project command, then start Agent Host"]
```

1. **Preview.** The [VS Code adapter](../extensions/vscode/src/sandboxes/aca.ts) requests [Azure DevOps access](https://learn.microsoft.com/en-us/azure/devops/repos/git/auth-overview) for the same selected account. The [project reader](../packages/aca-provisioning/src/git.ts) resolves the [revision](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/commits/get-commits?view=azure-devops-rest-7.1) and reads [configuration files](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/items/get?view=azure-devops-rest-7.1) at that commit. The user separately approves the billable plan.
2. **Transfer.** After verifying sandbox egress, the [provisioner](../packages/aca-provisioning/src/workspace.ts) starts a [temporary Git helper](../packages/aca-provisioning/src/checkout.ts) as the container user. It listens only on container loopback. The [workstation](../packages/aca-provisioning/src/azureRepos.ts) uses the ACA management credential for the SDK exec WebSocket. It obtains Azure DevOps access again and attaches that bearer only to the two [Git HTTP](https://git-scm.com/docs/gitprotocol-http) operations on the approved repository. It accepts ref discovery and a depth-one fetch for the reviewed commit. It rejects redirects, push and other destinations.
3. **Handoff.** The helper exits, the stream closes and setup checks the fetched commit before running project code. The checkout retains a clean HTTPS origin. Remote AHP gives the sandbox no Azure DevOps bearer, group secret, credential helper or ongoing Git egress. Reconnect uses only the normal ingress and host credentials. Failed checkout triggers the usual ownership-checked rollback.

**Trust boundary.** The developer token may cover other repositories that user can access. Restricting the two HTTP operations is an application control. The identity provider or CLI manages its own local sign-in cache. A compromised workstation could still misuse its credentials. The full selected revision is visible to the agent and anyone with adequate sandbox access. Verify that the group is approved for that source, even when working in one subdirectory. See [setup and limits](workspace-profiles.md#private-azure-repos).

### Separate demo operator

In the ACA demo, the [operator](../demos/vscode-aca/src/demo.ts) manages the terminal, local files and billable resources. The [ACA provisioning library](../packages/aca-provisioning/) works in one existing sandbox group. It accepts a management credential and two callbacks. One records recovery information. The other gives the caller the verified assignment and host key to store separately.

```mermaid
flowchart TB
    subgraph operator["Operator process"]
        demo["Demo launcher<br/>Prompts and cleanup"]
        admin["Azure CLI<br/>Group, roles and Foundry"]
        provision["ACA provisioning library<br/>Azure Sandboxes SDK"]
        journal["Recovery record<br/>Group, label and ID"]
        demo --> admin
        demo -->|Management credential and plan| provision
        provision -->|Checkpoint| journal
    end
    admin -->|Create or verify| group["East US 2 sandbox group"]
    provision -->|Create and configure| sandbox["Sandbox in the group"]
    group --> sandbox
    provision -->|Verified entry and key callback| demo
    demo -->|Map and protected key file| adapter["Client integration"]
    adapter -->|Connect via the TypeScript bridge| sandbox
```

The [Azure Sandboxes SDK](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) uses a management token for sandbox operations. A developer who only connects needs permission on the port and a host key. They need no permission to create or delete sandboxes.

### How a workspace becomes ready

In this **Direct Mode** example, ACA isolates the sandbox in a Linux microVM. Remote AHP starts **one Docker container inside it** named `ahp-workspace`. The .NET example replaces the default image of that container. It does not launch a second development container inside the first one.

```mermaid
flowchart TB
    plan["Review the group, identity and optional workspace profile"] --> vm["Boot the ACA sandbox<br/>Default disk image · azure-dev"]
    vm --> closed["Start with no exposed port<br/>Allow bootstrap downloads only"]
    closed --> docker["Start ahp-workspace<br/>Default base image or selected devcontainer.json"]
    docker --> stage["Check the VS Code archives<br/>Copy only approved files"]
    stage --> policy["Replace download rules with the approved runtime policy"]
    policy --> configure["Check out the pinned revision or initialize local Git<br/>Run postCreateCommand once if requested"]
    configure --> host["Start Agent Host inside Docker<br/>Verify a real WebSocket upgrade"]
    host --> listener["Start the host-key listener in the sandbox"]
    listener --> port["Publish port 8080 through ACA<br/>Read back the Entra policy and endpoint"]
    port --> save["Deliver the assignment and key separately"]
```

The [project configuration](workspace-profiles.md) can request a disk, CPU, memory, idle timeout and package access. The development container owns the toolchain and package restore command. The [bootstrap scripts](../packages/aca-provisioning/assets/) run once. Reconnecting by name preserves the selected model and workspace without reopening the source or replaying setup. The [.NET example](../demos/dotnet/) shows an AHP client editing a file and a local Git commit surviving reconnect.

### Who creates the host key?

Both modes generate the client key locally. In [Managed Mode](enterprise.md#how-it-works) the editor sends a verifier to the gateway. The steps below describe **Direct Mode** and the ACA demo. Creating a sandbox in the Azure portal alone does not run this code.

1. **Generate the client key.** After workspace setup, the [provisioner](../packages/aca-provisioning/src/workspace.ts) generates 32 random bytes on the machine running provisioning. It encodes them as 64 hexadecimal characters.
2. **Give the sandbox a verifier.** The provisioner uploads only the SHA-256 digest of that text to `/opt/acawss/host.sha256`. The [startup script](../packages/aca-provisioning/assets/start.sh) reads the verifier, removes the staging file and gives the verifier to the listener through a pipe.
3. **Start Agent Host.** The sandbox generates a different, random internal token. The [pinned VS Code CLI](https://github.com/microsoft/vscode/blob/b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97/cli/src/commands/agent_host.rs#L281-L407) reads it through `--connection-token-file /dev/stdin`. The launcher discards the CLI banner, which can include a token, and checks readiness with a WebSocket handshake.
4. **Save the client key.** After checking the published port and user, the library calls `saveKey`. The extension stores the key in VS Code Secret Storage. The [operator demo](../demos/vscode-aca/src/state.ts) instead writes an owner-only `host.key` beside `sessions.json` on the operator's workstation for a one-time import.

**What changed for the agent?** Older setups put a reusable client key in `/home/acadev/host.key` and a startup URL in `host.log`. Any process running as that user could read them. New setups create neither file. The listener runs outside Docker as an unprivileged sandbox user. The container sees only the internal handshake. A process that controls Agent Host may still access that internal credential and the workspace. It cannot use the internal credential as the external host key. The sandbox root account, Docker administrators and anyone with sandbox execution rights can inspect or replace the listener. Treat them as trusted. Full request URLs still need redaction at ingress.

**Existing sandboxes keep their original authentication.** Save any work and recreate the sandbox to adopt the new boundary. If a key may have leaked, close access and end active sessions first. Removing the local file or forgetting the saved key does not revoke a remote credential. The [standalone CLI](connect.md#private-pipe) accepts the host key on standard input. Sharing it alone grants no access through the developer-specific [Entra policy](../packages/aca-provisioning/src/policy.ts).

See [Sandboxes](sandboxes.md#host-token-lifecycle) for key delivery, reuse and operator responsibilities.

## Private networking

A private ACA deployment adds a network requirement. The workstation must already have an approved route to the sandbox. The bridge can verify a destination but cannot create that route.

```mermaid
flowchart TB
    pc["Developer workstation"]
    dns["Private DNS"]
    pe["Private Endpoint in the VNet"]
    proxy["ACA ingress proxy<br/>Terminates TLS and checks Entra access"]
    host["Sandbox listener checks the host key<br/>Agent Host checks the internal token"]
    service["Internal API or model endpoint"]
    pc -.->|Resolve the sandbox port hostname| dns
    dns -.->|Return the approved private IP| pc
    pc <-->|TCP 443 over a connected network| pe
    pe <-->|Azure Private Link| proxy
    proxy <-->|Upgrade to the exposed HTTP port| host
    host -->|Agent uses separately allowed egress| service
    style proxy fill:#fef3c7,stroke:#d97706,color:#78350f
    style host fill:#dcfce7,stroke:#16a34a,color:#14532d
```

1. **Can this machine reach the port?** The [Private Endpoint](https://sandboxes.azure.com/docs/sandboxes/private-endpoints) belongs to the Container Apps environment linked to the sandbox group. For private-only access, disable public network access there. Provide private DNS and a route from the workstation, for example over a corporate VPN or ExpressRoute. The bridge checks the DNS answers against the map and pins TCP to that IP while retaining the hostname for TLS and routing.
2. **Is this identity allowed?** The [per-port policy](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth) checks the Entra tenant and allowed principals outside the sandbox. With both object ID and email lists empty, access extends to the whole tenant. Check the effective policy after deployment.
3. **Does the bridge have the host key?** The sandbox listener checks the key on the forwarded request. A match proves possession of the key. Ingress checks the individual user's identity.

Private ingress governs traffic into the sandbox. Access from the agent to a database or model endpoint needs its own outbound route and permissions. Prompts, tool output and file contents can travel back to the client over AHP. Review those data flows and local chat storage under your organization's policy even when the checkout stays remote.

### Workstations without private routing

Use an approved VPN, VDI or routed workstation. A successful sign-in alone cannot establish private connectivity.

## Azure demos

**Example deployment with VS Code Agents and Foundry.** The [default demo](../demos/vscode-aca/) uses public, Entra-protected ingress, a standalone Agent Host with Copilot CLI in the sandbox and Microsoft Foundry for inference. The [private variant](../demos/vscode-aca/private-networking/) uses the same extension with a private route and a different provisioning setup.

```mermaid
flowchart TB
    client[VS Code Agents] -->|Loopback| app[VS Code extension]
    app -->|WSS with Entra token<br/>and host key| port[Public ACA ingress]
    port -->|HTTP upgrade| gate[Sandbox listener]
    gate -->|Private upgrade| host[Agent Host]
    host --> agent[Copilot CLI]
    agent --> files["/workspace"]
    agent -->|Responses| proxy[ACA egress]
    proxy -->|Managed identity| foundry[Public Foundry endpoint]
```

[Optional model registration](connect.md#foundry) opens a separate WebSocket before the bridge starts accepting clients. On a quick reconnect, the previous registration may still exist. The bridge checks the provider, source ID, display name and full definition before rejoining. A different account or an additional source stops setup.

### Access boundaries

| Connection | What the client or platform checks |
| --- | --- |
| AHP client to bridge | The bridge checks the local token. The [temporary VS Code profile](#where-the-local-token-is-exposed) can expose it to other applications running as the same user. |
| Workstation to ACA | The public demo uses DNS directly. The private connector verifies DNS and pins TCP to the configured IP. TLS verifies the hostname. The WebSocket handshake carries a bearer for `https://auth.adcproxy.io`. Proxy discovery and redirects are disabled. |
| Ingress to Agent Host | WSS terminates at ACA. The sandbox listener checks the host key and uses a separate token for the container. Treat access logs as sensitive. |
| Agent to Foundry | The demo allows a POST on one hostname and path. The egress proxy removes API keys and sets `Authorization` from the workload identity. Foundry sees that identity. |

An agent can run commands as its developer account. Any process allowed to reach the Foundry route in this sandbox can use the workload identity. Use dedicated sandboxes and least privilege. Revoking access may leave an existing WebSocket open.

### Where the workspace lives

![Example layout with two VS Code tasks using separate workspaces in Azure.](workspaces.svg)

**Which filesystem am I looking at?** In this Direct Mode example the portal shell starts in the sandbox as `root`. The folder picker in the Agents window is served by Agent Host in the container. It shows the directories that container user can see, including `/home/acadev` and `/workspace`. The folder you choose is a working directory. An agent can also read other files accessible to that Linux user.

```mermaid
flowchart TB
    dev["Developer · Agents window"] --> aca["ACA ingress · HTTPS 443"]
    subgraph vm["Sandbox microVM · Portal terminal"]
        listener["Remote AHP listener · 8080"] --> loop["VM loopback · 127.0.0.1:18080"]
        root["VM root · docker ps"] -.->|docker exec| shell
        subgraph dc["Docker container · ahp-workspace"]
            host["VS Code Agent Host · 8080"] --> shell["Container user · acadev by default"]
            shell --> work["/workspace · files and Git repository"]
            shell --> home["/home/acadev · tools and settings"]
        end
        loop -->|Docker port mapping| host
    end
    aca --> listener
```

An authorized operator can compare the two views from the portal. `docker ps` lists the running container. `docker exec` starts a command inside that existing container. The flags select the user and directory. `exit` returns to the VM.

```sh
docker ps
docker exec -it -u acadev -e HOME=/home/acadev -w /workspace ahp-workspace bash
whoami
pwd
ls -la
exit
```

Use the selected `remoteUser` and `workspaceFolder` if they differ. Opening a folder containing `.devcontainer/devcontainer.json` in Agents does not rebuild or nest the container. Choose the file at **creation** to change the environment. For the demo use **Folder** isolation. `acadev` cannot create a sibling directory at `/workspace.worktrees`. Save changes outside the sandbox before deletion.

**Who can open the portal shell?** Access to the HTTPS port alone grants no management permission. The [sandbox group role](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) used for self-service provisioning allows operations such as running setup commands. A user allowed to execute commands in this VM can reach Docker too. Restrict management rights and separate groups across trust boundaries. Use an operator-managed assignment for people who only need AHP.

## After the handshake

Once both sockets are open, the [WebSocket bridge](../packages/remote-ahp/src/index.ts) forwards JSON-RPC 2.0 text messages unchanged in both directions. Each socket pair ends together. On a normal close, the bridge forwards the status without exposing the peer's reason and waits up to five seconds for the acknowledgement. A fault cancels the other direction immediately. Other clients keep their own connections. The bridge never replays a turn.

The bridge checks message framing, enforces a 16 MiB message limit and bounds pending writes. The client and host remain responsible for tool approvals.

### Where to look when a connection fails

| Symptom | First check |
| --- | --- |
| Local endpoint is ready but no agent appears | Check that the bridge is still running and that it opened a remote WebSocket. A listening local port alone proves only local readiness. |
| VS Code Agents loses the local connection | Check that the original VS Code window is still open. Inspect the [extension log](../extensions/vscode/README.md#troubleshooting) for the upstream connection and selected provider events. |
| Private DNS mismatch or TCP timeout | Verify the hostname, configured IP and approved route from the workstation. An Azure sign-in cannot establish that route. |
| ACA handshake rejected | Check the selected tenant, principal and port policy, then verify the assigned key matches the running host. Never print either credential. |
| Connected but no usable model | Check host model configuration, inference identity and egress. [Optional Foundry registration](connect.md#foundry) uses a separate connection. |
| Connection drops during a command | Inspect the remote workspace before retrying. The command may have completed. |

### How does federation relate to identity?

A host delegating work to another host must still authenticate its own upstream connection. User access to ingress, permission to delegate work and a workload identity for model inference are separate decisions. This bridge does not delegate tasks or pass the developer’s Microsoft access token to Foundry.

## Other identity providers

A future IdentityServer integration needs a gateway that trusts the issuer. An AHP client could use authorization code with PKCE and request an access token for that gateway. The gateway would authorize the user for a specific task, audit the assignment and obtain its own Entra token for ACA. The gateway would need a separate credential for the Agent Host. ACA would see the gateway's identity.

Keep gateway destinations and token audiences bound to trusted configuration. The ACA route accepts only ACA hostnames and uses Entra. It has no OIDC gateway or automatic authentication fallback after an ingress rejection.

## First code walkthrough

1. Read the [echo tests](../packages/remote-ahp/test/bridge.test.cts) for a small client, local listener and upstream server. Compare the direct token and bearer modes.
2. In the VS Code extension, follow [workspace import](../extensions/vscode/src/importWorkspace.ts), [Microsoft sign-in](../extensions/vscode/src/authentication.ts) and [Azure CLI authentication](../extensions/vscode/src/azureCli.ts). An alias selects a destination. The host key is bound to its resolved sandbox, hostname and address.
3. Compare the [Marketplace launcher](../extensions/vscode/src/extension.ts) and [Insiders registration](../extensions/vscode/src/insiders.ts). Trace [the extension test](../extensions/vscode/test/extension.test.cts) through disconnect, key-file deletion, a fresh activation and a changed map.
4. Follow [Sandboxes](../extensions/vscode/src/sandboxes.ts) into the [Managed adapter](../extensions/vscode/src/sandboxes/managed.ts) and [shared provider contracts](../packages/sandboxes/src/index.ts). Compare the [Direct adapter](../extensions/vscode/src/sandboxes/aca.ts) and [ACA workspace setup](../packages/aca-provisioning/src/workspace.ts). The editor stores the key in Secret Storage. The [demo operator](../demos/vscode-aca/src/demo.ts) hands it off through a protected file.
5. For inference, inspect [model registration](../packages/remote-ahp/src/registration.ts). Its contributor socket has a different lifetime from each client connection.

## What belongs in another IDE?

A Node-based adapter can [import the core directly](../packages/remote-ahp/#embed-the-library). A JVM plugin can launch the CLI with a [private pipe](connect.md#private-pipe) and implement AHP over the returned socket. If an IDE integration expects a different protocol such as ACP, it needs a translator for sessions, streaming and approval decisions. This repository supplies AHP transport only.
