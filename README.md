# <img src="extensions/vscode/media/icon.png" alt="" width="56" height="56" align="center"> Remote - AHP

[![Install Remote - AHP from the VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp)

**Run coding agents inside your network. Review their work from your local editor.**

Suppose a test needs an internal API that only your development sandbox can reach. Ask the agent to run the test, review the command in VS Code and see the failing assertion in the same conversation. The checkout, build tools and API access stay on the remote host. No SSH is required.

Remote AHP connects VS Code or another [Agent Host Protocol (AHP)](https://microsoft.github.io/agent-host-protocol/) client to an Agent Host over a secure WebSocket (WSS). In VS Code you can also [create a sandbox](#create-a-sandbox-in-vs-code) and let the extension set up the host and its key.

[Try Sandboxes step by step](extensions/vscode/docs/sandboxes.md) · [Install in VS Code](#install-in-vs-code) · [Node.js CLI](packages/remote-ahp/) · [ACA provisioning library](packages/aca-provisioning/) · [Connect a client](docs/connect.md) · [C4 walkthrough](docs/onboarding.md) · [Architecture](docs/architecture.md) · [Roadmap](#roadmap)

## Why use a bridge?

An AHP client can connect directly if it can reach the host and supply every credential the connection requires. Remote AHP handles the WebSocket handshake when the client needs help with those checks.

**Example with VS Code desktop 1.151.1 and Azure Container Apps (ACA).** This deployment requires **two credentials on the same request**. ACA checks a Microsoft Entra access token. The Agent Host checks its own key. The [built-in VS Code connection](docs/architecture.md#vs-code-example) can send the host key, but its address setting has no way to add the Entra token.

```mermaid
flowchart TB
    subgraph local["Developer workstation"]
        client["VS Code Agents"]
        bridge["Remote AHP"]
        client <-->|Loopback WebSocket| bridge
    end
    subgraph azure["Private ACA deployment"]
        ingress["ACA ingress<br/>Checks Entra identity"]
        host["Agent Host<br/>Checks host key"]
        ingress <-->|Authorized connection| host
    end
    bridge <-->|WSS over an approved route| ingress
    style bridge fill:#dbeafe,stroke:#2563eb,color:#172554
```

The bridge obtains the Entra token, checks private DNS against the configured IP and opens the connection. Your network team controls the route to that IP. **The workstation still needs private connectivity on TCP 443.** The agent's access to internal services is configured separately.

[Follow the two checks step by step](docs/architecture.md#authentication) · [See what the platform team prepares](docs/architecture.md#before-the-first-connection)

## Connect

### Install in VS Code

Choose how VS Code Agents receives the temporary [local token](docs/architecture.md#local-token-security). Both **0.7.0** desktop packages include the same [TypeScript bridge](packages/remote-ahp/) and an on-demand sandbox provider. VS Code supplies the runtime.

| Edition | Install | Where to run Connect | Local token |
| --- | --- | --- | --- |
| Remote - AHP | [Marketplace](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) or [stable VSIX](extensions/vscode/docs/setup.md#install-from-vsix) for desktop 1.151+ | Original editor window | A temporary settings file passes the token to a new Agents window. Another app running as you may be able to read it. |
| Remote - AHP Insiders | [Experimental VSIX and explicit API opt-in](extensions/vscode/docs/insiders.md#install-and-connect) | Inside the Insiders Agents window | The extension registers the token in memory. If the proposed API is unavailable, the connection stops. |

Installing the Marketplace extension in Insiders still uses a file. Choose the Insiders VSIX for in-memory registration. See the [two connection paths](docs/architecture.md#can-vs-code-agents-keep-the-token-out-of-settings) and [validation results](docs/validation.md#insiders-vsix).

### Choose how to sign in to ACA

**Already using Azure CLI?** With either 0.7.0 edition, you can use the Microsoft Azure CLI application for the whole sandbox lifecycle without registering a custom Entra application. You need an authorized user and subscription.

```sh
az login --tenant "<tenant-id>"
az account set --subscription "<subscription-id>"
```

Run **Remote-AHP: Use Azure CLI for ACA** in the original editor or **Remote-AHP Insiders: Use Azure CLI for ACA** inside Agents. Confirm the user, tenant and subscription. Leave the executable override empty. The [setup guide](extensions/vscode/docs/setup.md#azure-cli) explains what gets saved.

**Prefer VS Code Microsoft sign-in?** It remains the default. Run **Check Microsoft Sign-in for ACA** to verify access and optionally select an approved public client. [Why tenant-wide consent cannot fix `AADSTS65002`](extensions/vscode/docs/setup.md#can-tenant-wide-consent-enable-the-built-in-vs-code-client).

### Create a sandbox in VS Code

**Sandboxes** creates a fresh, billable workspace in an existing Azure Container Apps (ACA) sandbox group in East US 2. ACA is the first provider. [Follow the manual walkthrough](extensions/vscode/docs/sandboxes.md) to check sign-in, verify reconnect after reload and remove the test sandbox. Already have an assignment? [Connect directly](#connect-to-an-aca-workspace).

1. Run **Remote-AHP: Sandboxes...** or **Remote-AHP Insiders: Sandboxes...** in the Insiders Agents window. Choose **Create Sandbox...** and name it.
2. Select a sign-in method if prompted and paste the sandbox group resource ID. Azure CLI supplies the tenant automatically. Review the network exposure, account, inference access and lifetime before approving creation.
3. Choose **Connect** and open `/workspace`. The extension saves the verified host key directly in Secret Storage. Reconnect by selecting the name in **Connect to Host...**. Each sandbox keeps its original sign-in method for reconnect and deletion. No local `host.key` or session map is needed.
4. **Disconnect** ends the bridge. To remove the remote workspace, open **Sandboxes...**, select its name and confirm **Delete Sandbox...**. Save your work first. The sandbox requests idle suspension after 15 minutes and automatic deletion after one hour.

### Connect to an ACA workspace

These steps use Remote - AHP 0.7.0 from the Marketplace. In Insiders, use the **Remote-AHP Insiders** commands in Agents, import the assignment separately and stay in that window. Other clients can [embed the bridge or launch the CLI](docs/architecture.md#integrating-an-ahp-client).

1. **Check your identity.** Choose the [sign-in method](#choose-how-to-sign-in-to-aca) for the account authorized on the sandbox port.
2. **Import once.** Get a trusted `sessions.json` and matching owner-only `host.key` from the operator. Run **Remote-AHP: Import ACA Workspace...**, enter the absolute map path, and confirm the sandbox ID. The extension stores the key in VS Code Secret Storage. Keep the map in place.
3. **Connect.** Run **Remote-AHP: Connect to Host...**, select the alias, then choose **Remote - AHP** in the new Agents window. Open the remote workspace. The original window owns the bridge, so leave it running.
4. **Reconnect.** Close Agents, run **Remote-AHP: Disconnect**, then select the same alias again. The extension requests a current Entra token through your selected provider and reuses the saved host key. A sign-in policy can still ask you to authenticate again. [Replace or forget a key](docs/connect.md#reconnect-and-rotation) when your assignment changes.

Already have a [session map](docs/connect.md#session-map) with several hosts? Enter a name in **Connect to Host...** and choose whether to save its key.

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant VS as VS Code extension
    participant Secrets as Secret Storage
    participant MS as VS Code or Azure CLI
    participant ACA as ACA ingress
    participant Host as Agent Host
    Dev->>VS: Import and verify assignment once
    VS->>Secrets: Save the host key for this destination
    loop Connect or reconnect
        Dev->>VS: Choose the same workspace
        VS->>Secrets: Read saved key
        VS->>MS: Request a current ingress token
        VS->>ACA: WSS upgrade with bearer and host key
        ACA->>Host: Forward after authorizing the user
        Host-->>VS: Accept matching key through ingress
    end
```

### Try the ACA demo

The demo is a separate operator tool. Install its two packages from the repository root with Node 24. Complete the [preflight checks](demos/vscode-aca/#start-from-scratch) before launching. **The last command creates billable Azure resources** in the active subscription. Keep the terminal open for cleanup.

```sh
npm --prefix packages/aca-provisioning ci --ignore-scripts
npm --prefix demos/vscode-aca ci --ignore-scripts
./demos/vscode-aca/run
```

The default demo uses **public, Entra-protected ingress** in East US 2. The [operator](demos/vscode-aca/src/foundation.ts) uses Azure CLI for the disposable infrastructure. The [TypeScript provisioning library](packages/aca-provisioning/) uses the Azure Sandboxes SDK to create a sandbox, install Agent Host, configure the host key and verify port access. It accepts a caller-supplied identity and key storage callback. The extension uses the selected sign-in method for connections. The sandbox uses managed identity for Foundry inference. The [private variant](demos/vscode-aca/private-networking/) requires an existing foundation and a routed workstation.

In the [live public ACA test](docs/validation.md#public-endpoints), the packaged 0.5.0 extension connected to a sandbox prepared by the TypeScript library. After deleting `host.key` and reloading VS Code, selecting **demo** reopened the connection without a key prompt. Copilot CLI recalled the Node test result in the same chat without running the command again.

### From the terminal

The [Node CLI](packages/remote-ahp/) uses the same library, with its own Azure Identity provider. Redirect the host key from a protected file.

```sh
remote-ahp connect fix < ~/.config/remote-ahp/fix.key
```

Run the printed VS Code command in another terminal. The CLI never reads VS Code Secret Storage. See [Azure connections](docs/connect.md#azure-sandbox).

### Bring your own server

Pass an AHP WebSocket URL in place of the workspace name. This route needs no Azure account or session map.

```sh
remote-ahp connect wss://agents.example.org/ahp
```

For authenticated servers, [supply a token or bearer](docs/connect.md#direct-server) through standard input. Local testing also supports `ws://127.0.0.1:PORT`.

### Bring your own client

Both routes work with an IDE, CLI or application that opens the local WebSocket and negotiates a compatible AHP version with the host.

| Client | Add to either command |
| --- | --- |
| [VS Code Agents](docs/connect.md#vs-code-agents) | Nothing. The disposable profile is the default. |
| A client that launches the bridge | [`--stdio`](docs/connect.md#private-pipe) for a private pipe |
| A separately launched client | [`--endpoint-file PATH`](docs/connect.md#endpoint-file) for a private file |

The pipe or file carries a sensitive local URL. AHP messages travel over the WebSocket.

## Build and test

Use Node.js 24 for development. From the repository root run

```sh
bash scripts/install.sh
bash scripts/check.sh
```

The [offline checks](docs/validation.md#running-checks-from-this-checkout) build and test two universal VSIX files and create separate CLI and provisioning tarballs under `dist/`. See [platforms](docs/platforms.md) for installation and [the library example](packages/remote-ahp/#embed-the-library) for integrations.

## Roadmap

The [ACA workspace design](docs/aca-workspace-design.md) covers self-service provisioning and the remaining work on key rotation and managed delivery to other developers.

Next, verify the caller identity in Foundry logs and measure setup time and cost. Then repeat the same test with Docker Sandboxes and a different agent harness, changing one component at a time.

[Full roadmap](docs/roadmap.md) · [Desktop packages](docs/platforms.md) · [MIT license](LICENSE)
