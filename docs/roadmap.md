# Remote AHP roadmap

**Connect any AHP client to the coding agents exposed by any compatible
Agent Host.** A developer should be able to switch from an IDE to a CLI,
change the agent or move the host without rewriting the client integration.

Keep the default bridge a single native executable. Use AHP for sessions
and tool approvals. Keep client-specific setup, hosting infrastructure,
identity and model registration separate from message forwarding.

[Version 0.1.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.1.0)
offers [two editor-independent ways to connect](connect.md#client-integration).
Its [remote destination](architecture.md#supported-destinations) is still
specific to Azure Container Apps. The [validation record](validation.md)
separates offline release checks from the earlier live trial.

## 1. Verify the direct connection

The [.NET 10 client](../src/RemoteAHP/) separates session lookup,
authentication, WebSocket forwarding and client setup. A client can use
the same bridge with or without a VS Code profile.

```mermaid
flowchart TB
    CLI["remote-ahp connect"] --> Config["Session map"]
    CLI --> Local["Local endpoint"]
    CLI --> Bridge["AHP bridge"]
    Local --> File["Endpoint file or pipe"]
    Local -.-> Profile["Optional VS Code profile"]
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
- Run a headless AHP client from the command line against a host with
  a preconfigured model. Discover the WebSocket over a [private pipe](connect.md#private-pipe),
  negotiate AHP, approve a test command and check the result. Repeat
  using an [endpoint file](connect.md#endpoint-file). Both runs should work
  without an installed IDE or Foundry registration.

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
- Run the same task with the IDE and CLI against one host. Then keep
  the client fixed and change the agent and model provider one at a time.
  Record the negotiated version, required capabilities and tool results.
- Keep SSH over wstunnel as a proposed, separately installed compatibility
  tool. An AHP failure must never trigger an automatic switch to SSH.

## 4. Support more AHP servers

Separate the Azure destination and authentication rules from the WebSocket
bridge. Add an explicit connection option for an operator-approved AHP
server with its own endpoint, credentials and trust settings. Keep private
Azure connections bound to their current DNS, IP and token checks. Never
forward an Azure credential to an unrelated host.

Verify the same client against two independent Agent Host implementations.
Each must complete initialization, report available agents and support
a tool approval round trip. Document incompatible versions, capabilities
and transports so a client can report a useful error.

[Project overview](../README.md) · [Architecture and access boundaries](architecture.md)
