# Architecture

The [.NET client](../src/RemoteAHP/Program.cs) runs on the workstation. Kestrel
listens on a random IPv4 loopback port. An AHP client connects using a
fresh local token. The client forwards JSON-RPC 2.0 text messages to the
remote Agent Host. Each socket pair ends together. The client never
replays a turn.

```mermaid
flowchart LR
  editor[VS Code Agents or another AHP client] -->|Loopback| app[Native client]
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
| Editor to local adapter | Random token in a private pipe, endpoint file or isolated VS Code profile. The remote token stays out of the profile. |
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

## Integrating an editor

Run the native executable as a child process on the same machine as the
AHP client. Give each connection a private directory. Pass arguments
without a shell. Follow the [private pipe or endpoint file
instructions](connect.md#other-ahp-clients) to open the WebSocket.
The client owns AHP initialization, capability negotiation, session selection and tool approvals. Stop the child on disconnect.

A future **Remote - AHP** extension could provide host selection and
credential storage. Keep Azure authentication and network handling in
the CLI so another editor can use the same executable. The current
VS Code integration uses a disposable Agents profile.
