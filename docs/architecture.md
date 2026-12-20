# Architecture

An **AHP client** can be an IDE, a command-line tool or a custom app.
The **Agent Host** is the AHP server. It exposes coding agents and manages
their sessions. The client and host negotiate a shared protocol version
and capabilities. The host determines which agents the client can use.

The [native bridge](../src/RemoteAHP/Program.cs) runs beside the client.
It opens a random IPv4 loopback port and issues a fresh local token.
After the client connects, the [WebSocket bridge](../src/RemoteAHP/Transport/WebSocketBridge.cs)
forwards JSON-RPC 2.0 text messages unchanged in both directions. Each
socket pair ends together. The bridge never replays a turn.

## Supported destinations

[AHP supports several transports](https://microsoft.github.io/agent-host-protocol/specification/transport).
Remote AHP uses WebSockets. Its [session resolver](../src/RemoteAHP/Sessions/SessionResolver.cs)
accepts only `*.azurecontainerapps.io` hosts and private IPv4 addresses.
[Private ingress](../src/RemoteAHP/Transport/PrivateIngress.cs) connects to
`wss://HOST/` on port 443 using an Entra bearer and the host's `tkn`
query parameter. A standalone AHP server at an arbitrary URL cannot be
used with this release.

## Azure example

The [desktop trial](../trial/README.md) uses VS Code Agents as the client,
a standalone Agent Host with Copilot in the sandbox and Microsoft Foundry
for inference. The bridge can also connect to a host with its own model
configuration. Foundry registration is optional.

```mermaid
flowchart LR
  client[VS Code Agents] -->|Loopback| app[remote-ahp]
  app -->|WSS and Entra| port[ACA private ingress]
  port -->|HTTP upgrade| host[Agent Host]
  host --> agent[Copilot]
  agent --> files["/workspace"]
  agent -->|Responses| proxy[ACA egress]
  proxy -->|Managed identity| foundry[Private Foundry]
```

## Access boundaries

| Connection | What the client or platform checks |
| --- | --- |
| AHP client to bridge | Random token in a private pipe, endpoint file or isolated VS Code profile. The remote token stays out of the profile. |
| Workstation to ACA | The direct path checks the private DNS address and pins TCP to the configured IP. TLS verifies the hostname. The WebSocket handshake carries a bearer for `https://auth.adcproxy.io`. Proxy discovery and redirects are disabled. |
| Ingress to Agent Host | WSS terminates at ACA. The host checks the per-task token sent in the request target. Treat access logs as sensitive. |
| Agent to Foundry | The trial allows a POST on one hostname and path. The egress proxy removes API keys and sets Authorization from the workload identity. Foundry sees that identity. |

An agent can run commands as its developer account. The adapter checks
message framing and a 16 MiB limit. It does not authorize individual
tool actions. Any process allowed to reach the transformed route in
the sandbox can use its identity. Use dedicated sandboxes and least
privilege. An already-open socket does not guarantee immediate revocation.

## Authentication

The [CLI](../src/RemoteAHP/Program.cs) constructs one
[Azure Identity provider](../src/RemoteAHP/Authentication/AzureIdentityProvider.cs)
for the session. [Private ingress](../src/RemoteAHP/Transport/PrivateIngress.cs)
requests an access token through
[`IAccessTokenProvider`](../src/RemoteAHP/Authentication/IAccessTokenProvider.cs)
for every authenticated upgrade. The fixed scope is
`https://auth.adcproxy.io/.default` for
[ACA sandbox ingress](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth).
An expired or malformed token fails the handshake. Renewing credentials
does not change the identity on an open socket.

```mermaid
sequenceDiagram
    participant Client as AHP client
    participant Bridge as remote-ahp
    participant SDK as Azure Identity
    participant ACA as Private ACA ingress
    participant Host as Agent Host
    Client->>Bridge: Local WebSocket and loopback token
    Bridge->>SDK: Request ingress access token
    SDK-->>Bridge: Access token and expiry
    Bridge->>ACA: WSS upgrade with Entra bearer and host token
    ACA->>ACA: Authorize tenant and principal
    ACA->>Host: Forward upgrade without Entra bearer
    Host->>Host: Verify host token
    Host-->>Client: AHP over the established bridge
```

## Other identity providers

A future IdentityServer integration needs a gateway that trusts the
issuer. The native client could use authorization code with PKCE and
request an access token for that gateway. The gateway would authorize
the user for a specific task, audit the assignment and obtain its own
Entra token for ACA. The gateway would need a separate credential for
the Agent Host. ACA would see the gateway's identity.

Keep gateway destinations and token audiences bound to trusted
configuration. The current direct route accepts only ACA hostnames
and uses Entra. It has no OIDC gateway or automatic authentication
fallback after an ingress rejection.

## Where the workspace lives

![Example layout with two VS Code tasks using separate .NET workspaces in Azure.](workspaces.svg)

The [fixture setup](../trial/setup.sh) creates a Linux developer container
inside a sandbox and stages a pinned VS Code build. The host runs as
`acadev`. Files live under the container's `/workspace`, separate from the
outer sandbox filesystem shown in the portal. Export any work before
deleting a real workspace. The disposable fixture is safe to discard.

## Workstations without private routing

The explicit [trial relay](../trial/relay.cs) runs on Azure Container
Instances (ACI) in the VNet. The Mac reaches the public ACI management
endpoint, which carries a framed TCP stream. The relay verifies private
DNS and opens only the configured ingress IP on port 443. The Mac still
negotiates TLS with ACA and supplies its own Entra and host credentials.
The relay has no assigned Azure identity or host token. Two distinct file
descriptors separate the terminal stream from runtime console handling.

This route is a test convenience. No relay starts automatically. Do not use
it where public management endpoints are forbidden. Software downloads,
Azure management and identity services have separate network requirements.

<a id="integrating-an-editor"></a>

## Integrating an AHP client

Run the bridge on the same machine as the client. When launching a child
process, pass arguments without a shell and use the [private pipe](connect.md#private-pipe).
For a separately launched bridge, use a new [endpoint file](connect.md#endpoint-file)
in a private directory. Both methods return a local WebSocket URL.

The client handles AHP initialization, session selection and tool approval
prompts. Stop the bridge when the session ends. Keep editor-specific
features such as the [VS Code profile](connect.md#vs-code-agents) separate
from authentication and forwarding.
