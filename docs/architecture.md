# Architecture

The [file-based client](../aca-tunnel.cs) runs on the workstation. Kestrel
listens on a random IPv4 loopback port. VS Code connects to it using a
fresh local token. The client forwards JSON-RPC 2.0 text messages to the
remote Agent Host. Each socket pair ends together. The client never
replays a turn.

```mermaid
flowchart LR
  editor[VS Code Agents] -->|Loopback| app[Native client]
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
| Editor to local adapter | Random token in an isolated user-data directory. The remote token stays out of the profile. |
| Workstation to ACA | The direct path checks the private DNS address and pins TCP to the configured IP. TLS verifies the hostname. The WebSocket handshake carries a bearer for `https://auth.adcproxy.io`. Proxy discovery and redirects are disabled. |
| Ingress to Agent Host | WSS terminates at ACA. The host checks the per-task token sent in the request target. Treat access logs as sensitive. |
| Agent to Foundry | The trial allows a POST on one hostname and path. The egress proxy removes API keys and sets Authorization from the workload identity. Foundry sees that identity. |

An agent can run commands as its developer account. The adapter checks
message framing and a 16 MiB limit. It does not authorize individual
tool actions. Any process allowed to reach the transformed route in
the sandbox can use its identity. Use dedicated sandboxes and least
privilege. An already-open socket does not guarantee immediate revocation.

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
