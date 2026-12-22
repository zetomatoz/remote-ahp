# Remote AHP for new developers

**Keep the editor local and run the coding agent beside the remote checkout.** Remote AHP connects the two when the agent needs build tools, source code or private services that live on another machine. You need a reachable Agent Host that speaks the Agent Host Protocol (AHP) over WebSockets. You don't need SSH.

**VS Code example.** Imagine asking “Why is this test failing?” The agent proposes `node anonymous-get.mjs`. You approve it locally, the agent runs it against the remote checkout, and you see the assertion in the conversation. If the agent edits a file, look for that edit in the **remote** checkout. The bridge forwards messages and does no file synchronization.

## C4 level 1 · System context

Read the arrows as interactions. Blue marks the software in this repository. The client and Agent Host agree on protocol capabilities, sessions and tool approvals. Remote AHP handles the connection between them.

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

## C4 level 2 · Containers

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
    ingress["Azure Container Apps private ingress<br/>External access control"]
    host["Agent Host<br/>External AHP server"]
    operator["Setup in VS Code Sandboxes or demo operator<br/>ACA provisioning library and Azure SDK"]
    operator -.->|Prepare sandbox and start host| host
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

**On ACA, three checks happen at different places.** The bridge checks the local secret, ACA ingress checks the Entra bearer, and the Agent Host checks its own token. Private ACA also needs matching DNS and a route to TCP 443. A direct URL skips Azure Identity and the session map entirely.

## C4 level 3 · Components in the TypeScript bridge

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

For ACA, the library requests a token for the ingress service through a callback supplied by the application. The standalone CLI loads Azure Identity on demand. In the [VS Code example](architecture.md#vs-code-example), the extension imports the library directly and uses VS Code Microsoft sign-in or explicitly selected Azure CLI authentication. The extension runs the bridge in process. Only the Azure CLI option starts `az` for account and token requests.

## First code walkthrough

1. Read the [echo tests](../packages/remote-ahp/test/bridge.test.cjs) for a small client, local listener and upstream server. Compare the direct token and bearer modes.
2. In the VS Code extension, follow [workspace import](../extensions/vscode/src/importWorkspace.ts), [Microsoft sign-in](../extensions/vscode/src/authentication.ts) and [Azure CLI authentication](../extensions/vscode/src/azureCli.ts). An alias selects a destination. The host key is bound to its resolved sandbox, hostname and address.
3. Compare the [Marketplace launcher](../extensions/vscode/src/extension.ts) and [Insiders registration](../extensions/vscode/src/insiders.ts). Trace [the extension test](../extensions/vscode/test/extension.test.cjs) through disconnect, key-file deletion, a fresh activation and a changed map.
4. Follow [Sandboxes](../extensions/vscode/src/sandboxes.ts) into the [ACA adapter](../extensions/vscode/src/sandboxes/aca.ts) and [provisioning library](../packages/aca-provisioning/src/workspace.ts). The library installs the key on the host. The editor's `saveKey` callback stores the matching key directly in Secret Storage. Compare the [demo operator](../demos/vscode-aca/src/demo.ts), which hands it off through a protected file.
5. For inference, inspect [model registration](../packages/remote-ahp/src/registration.ts). Its contributor socket has a different lifetime from each client connection.

## What belongs in another IDE?

A Node-based adapter can [import the core directly](../packages/remote-ahp/#embed-the-library). A JVM plugin can launch the CLI with a [private pipe](connect.md#private-pipe) and implement AHP over the returned socket. If an IDE integration expects a different protocol such as ACP, it needs a translator for sessions, streaming and approval decisions. This repository supplies AHP transport only.

[Validation](validation.md) · [Connection guide](connect.md) · [Architecture](architecture.md)
