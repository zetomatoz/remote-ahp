# Architecture

An **AHP client** can be an IDE, a command-line tool or a custom app.
The **Agent Host** is the AHP server. It exposes coding agents and manages
their sessions. The client and host negotiate a shared protocol version
and capabilities. The host determines which agents the client can use.

The [native bridge](../src/RemoteAHP/Program.cs) runs beside the client.
It opens a random IPv4 loopback port and issues a fresh local token.
After the client connects, the [WebSocket bridge](../src/RemoteAHP/Transport/WebSocketBridge.cs)
forwards JSON-RPC 2.0 text messages unchanged in both directions. Each
socket pair ends together. On a normal close, the bridge forwards the status
without exposing the peer's reason and waits up to five seconds for the
acknowledgement. A fault cancels the other direction immediately. Other
clients keep their own connections. The bridge never replays a turn.

## Which connection path do I need?

| Where the host runs | What to use | What the workstation needs |
| --- | --- | --- |
| Any reachable AHP server with a supported WebSocket handshake | `connect wss://host/path` | Network access to the host and its chosen credential |
| An Entra-protected port on a private ACA sandbox | `connect NAME` | Private DNS, a route to TCP 443, an allowed Azure identity and a host token |
| Public ACA sandbox in the default demo | [Demo client](../demos/vscode-aca/) | Direct WSS, Azure CLI sign-in and the host token |
| A Mac outside the demo VNet | [Separate demo client](../demos/vscode-aca/private-networking/README.md) | Temporary ACI relay and Azure CLI access for the experiment |

For private ingress, a machine inside the VNet can skip the relay. The network alone cannot
authenticate a developer to an Entra-protected port. A machine signed in
to the tenant also needs a route to the endpoint and correct DNS.

## Supported destinations

[AHP supports several transports](https://microsoft.github.io/agent-host-protocol/specification/transport).
Remote AHP uses WebSockets. The argument to `connect` selects the upstream
before the bridge reads credentials. Both routes use the same loopback
listener and forwarding code. Neither route retries through the other.

- A URL selects the [direct connector](../src/RemoteAHP/Transport/DirectServer.cs).
  It uses platform TLS validation for WSS and permits plain WS only on
  loopback. It disables redirects, cookies and proxy discovery. It accepts
  an explicit host token, bearer or anonymous connection. Azure Identity
  is never initialized on this path.
- A workspace name selects ACA. Its [session resolver](../src/RemoteAHP/Sessions/SessionResolver.cs)
  accepts only `*.azurecontainerapps.io` hosts and private IPv4 addresses.
  [Private ingress](../src/RemoteAHP/Transport/PrivateIngress.cs) connects to
  `wss://HOST/` on port 443 using an Entra bearer and the host's `tkn`
  query parameter.

## Azure demos

The [default demo](../demos/vscode-aca/) uses VS Code Agents as the client,
a standalone Agent Host with Copilot CLI in the sandbox and Microsoft Foundry
for inference. In the [verified run](validation.md#public-endpoints), VS Code
prompted for approval on the Mac. Copilot CLI ran the command in the remote
`/workspace` and returned the result over AHP. Foundry registration is
optional when a host already has its own model configuration.

The [demo session reader](../demos/shared/aca/Bridge/DemoSession.cs) selects
direct WSS only for a public session marked `"network":"public"`. It accepts
a single DNS label under `eastus2.adcproxy.io`. An [unlinked sandbox group](https://sandboxes.azure.com/docs/sandboxes/private-endpoints)
uses this regional domain and can omit the environment ID, default domain
and public access fields. A private
session requires the pinned address and a sibling `relay.id`. Neither route
falls back to the other. The packaged client only accepts private named sessions.

```mermaid
flowchart LR
  client[VS Code Agents] -->|Loopback| app[RemoteAHP.Demo]
  app -->|WSS and Entra| port[Public ACA ingress]
  port -->|HTTP upgrade| host[Agent Host]
  host --> agent[Copilot CLI]
  agent --> files["/workspace"]
  agent -->|Responses| proxy[ACA egress]
  proxy -->|Managed identity| foundry[Public Foundry endpoint]
```

## Access boundaries

| Connection | What the client or platform checks |
| --- | --- |
| AHP client to bridge | Random token in a private pipe, endpoint file or isolated VS Code profile. The remote token stays out of the profile. |
| Workstation to ACA | The public demo uses DNS directly. The private connector verifies DNS and pins TCP to the configured IP. TLS verifies the hostname. The WebSocket handshake carries a bearer for `https://auth.adcproxy.io`. Proxy discovery and redirects are disabled. |
| Ingress to Agent Host | WSS terminates at ACA. The host checks the per-task token sent in the request target. Treat access logs as sensitive. |
| Agent to Foundry | The demo allows a POST on one hostname and path. The egress proxy removes API keys and sets Authorization from the workload identity. Foundry sees that identity. |

An agent can run commands as its developer account. The adapter checks
message framing and a 16 MiB limit. It does not authorize individual
tool actions. Any process allowed to reach the transformed route in
the sandbox can use its identity. Use dedicated sandboxes and least
privilege. An already-open socket does not guarantee immediate revocation.

## Authentication

For ACA, the [CLI](../src/RemoteAHP/Program.cs) constructs one
[Azure Identity provider](../src/RemoteAHP/Authentication/AzureIdentityProvider.cs)
for the session. [Private ingress](../src/RemoteAHP/Transport/PrivateIngress.cs)
requests an access token through
[`IAccessTokenProvider`](../src/RemoteAHP/Authentication/IAccessTokenProvider.cs)
for every authenticated upgrade. The [Azure endpoint definitions](../src/RemoteAHP/AzureEndpoints.cs) keep
the sandbox scope and Foundry URL separate. The [ACA ingress documentation](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth)
identifies `https://auth.adcproxy.io` as the resource for the port. The
Azure SDK requests `https://auth.adcproxy.io/.default` from Entra. This
string identifies the intended recipient of the token. The WebSocket
opens to the sandbox hostname in the session map. Direct URLs cannot
select this credential or change its audience.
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
configuration. The ACA route accepts only ACA hostnames
and uses Entra. It has no OIDC gateway or automatic authentication
fallback after an ingress rejection.

## Where the workspace lives

![Example layout with two VS Code tasks using separate .NET workspaces in Azure.](workspaces.svg)

The [fixture setup](../demos/vscode-aca/setup.sh) creates a Linux developer container
inside a sandbox and stages a pinned VS Code build. The host runs as
`acadev`. Files live under the container's `/workspace`, separate from the
outer sandbox filesystem shown in the portal. Export any work before
deleting a real workspace. The disposable fixture is safe to discard.

## Workstations without private routing

The explicit [demo relay](../demos/shared/aca/private-networking/relay.cs) runs on Azure Container
Instances (ACI) in the VNet. The Mac reaches the public ACI management
endpoint, which carries a framed TCP stream. The relay verifies private
DNS and opens only the configured ingress IP on port 443. The Mac still
negotiates TLS with ACA and supplies its own Entra and host credentials.
The relay has no assigned Azure identity or host token. Two distinct file
descriptors separate the terminal stream from runtime console handling.

Only the [demo executable](../demos/shared/aca/Bridge/) includes the ACI stream and
deliberate authorization failures. The production CLI and bundled extension
contain neither component. Avoid the relay where public management
endpoints are forbidden. Software downloads,
Azure management and identity services have separate network requirements.

<a id="integrating-an-editor"></a>

## Integrating an AHP client

Run the bridge on the same machine as the client. When launching a child
process, pass arguments without a shell and use the [private pipe](connect.md#private-pipe).
For a separately launched bridge, use a new [endpoint file](connect.md#endpoint-file)
in a private directory. Both methods return a local WebSocket URL.

A different sandbox platform can expose a reachable WSS path with an
anonymous handshake, a `tkn` query token or an HTTP bearer. Both peers
must support AHP over JSON-RPC 2.0 text messages. A provider that mandates
a proprietary tunnel, custom handshake, mTLS client certificate or an
outbound HTTP proxy needs an adapter or gateway. Foundry registration
is optional and specific to the Azure route.

The client handles AHP initialization, session selection and tool approval
prompts. Stop the bridge when the session ends. Keep editor-specific
features such as the [VS Code profile](connect.md#vs-code-agents) separate
from authentication and forwarding.
