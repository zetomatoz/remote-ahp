# Remote AHP roadmap

A developer should be able to change editors or model providers without
changing how the workstation connects to a sandbox. Keep the default
client a single native executable. Keep Azure provisioning in the example
and editor-specific behavior in the integrations.

[Version 0.1.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.1.0)
ships the desktop client. The [validation record](validation.md) separates
the release checks from the earlier live trial. The milestones below
describe what still needs evidence.

## 1. Verify the direct connection

The [.NET 10 client](../src/RemoteAHP/) separates session lookup,
authentication, WebSocket forwarding and editor setup. A client can use
the same bridge with or without a VS Code profile.

```mermaid
flowchart TB
    CLI["remote-ahp connect"] --> Config["Session map"]
    CLI --> Local["Local endpoint"]
    CLI --> Bridge["AHP bridge"]
    Local --> File["Endpoint file or pipe"]
    Local --> Profile["VS Code profile"]
    Bridge --> Ingress["Private ingress"]
    CLI -.-> Registration["Optional Foundry registration"]
    Registration --> Ingress
    Ingress --> Auth["Access token provider"]
    Auth --> Azure["Azure Identity"]
```

- Repeat the live trial with the released [Azure Identity integration](connect.md#azure-authentication).
  From a [managed Windows VDI](platforms.md#windows-vdi), verify corporate
  sign-in, private DNS and a full agent turn over TCP 443 without a public relay.
- Repeat from a [privately routed Azure VM](connect.md#direct-managed-identity-on-an-azure-vm)
  with a managed identity. Check rejection of missing or invalid credentials
  at both ingress and the Agent Host.
- Connect to a host with a preconfigured model using a [private pipe](connect.md#private-pipe).
  Verify that the client needs neither Foundry registration nor a VS Code profile.

Supporting [another OIDC issuer](architecture.md#other-identity-providers)
such as IdentityServer requires a gateway that trusts it. The direct
Azure Container Apps route uses Microsoft Entra ID.

## 2. Make the Azure example reproducible

Move the [current trial](../trial/README.md) into `examples/dotnet-foundry/`.
Publish a versioned OCI image with the .NET SDK and Agent Host. Keep the
optional Azure Container Instances relay and negative authentication
probes in the test harness. The target deployment uses this direct route.

```mermaid
flowchart LR
    Client["AHP client"] -->|Loopback| Adapter["remote-ahp"]
    Adapter -->|WSS and Entra| Ingress["ACA private ingress"]
    Ingress --> Host["Agent Host"]
    Host --> Workspace[".NET workspace"]
    Host -->|Managed identity via ACA egress| Foundry["Private Foundry"]
```

Automate provisioning, evidence collection and cleanup. Ask the agent to
run `dotnet test --no-restore --filter AnonymousGet` once, with explicit
user approval. The fixture deliberately returns HTTP 200 where the test
expects 401. The test must exit with code 1. The harness passes only if
the agent reports the correct failure, the model request is attributed
to the sandbox identity and cleanup removes the temporary resources.

## 3. Verify isolation and portability

- Run two tasks at once with distinct checkouts. Swap their host tokens
  and confirm both hosts reject the wrong credential. Revoke access while
  a socket is open and record when the change takes effect.
- Repeat the same task with a second AHP client and a second model provider.
  Keep the transport unchanged and document any protocol requirements.
- Keep SSH over wstunnel as a proposed, separately installed compatibility
  tool. An AHP failure must never trigger an automatic switch to SSH.

[Project overview](../README.md) · [Architecture and access boundaries](architecture.md)
