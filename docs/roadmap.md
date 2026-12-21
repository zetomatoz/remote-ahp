# Remote - AHP roadmap

A developer should be able to change editors, agents or sandbox providers
without changing how the client connects. Keep the bridge small enough to
ship as one native executable and keep provider-specific authentication
out of the [WebSocket forwarding path](architecture.md#supported-destinations).

## Where we are

| Scope | What works | What remains open |
| --- | --- | --- |
| [CLI 0.2.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.2.0) and [VS Code extension](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) | Named ACA workspaces and direct WebSocket URLs. The extension bundles the native bridge. | A full turn against an independently implemented AHP server. |
| [ACA and Foundry trial](validation.md#live-private-aca-and-foundry-trial) | VS Code approved a command and received the expected test failure. Foundry attributed inference to the sandbox identity. | The Mac used a temporary ACI relay. Direct access from a corporate network still needs a live test. |
| [Source tree](validation.md#running-checks-from-this-checkout) | The packaged bridge runs without the self-test server or ACI relay code. Tests and trial tools have separate entry points. | Release the cleanup after package and live validation. |

## Next up · C# maintainability

Keep the CLI syntax, endpoint JSON and WebSocket behavior stable. Each
change below should be small enough to review and test independently.

- **Make invalid connection choices impossible.** [ConnectCommand](../src/RemoteAHP/Commands/ConnectCommand.cs)
  currently pairs two nullable destinations with a path and a boolean.
  Represent one destination and one output choice explicitly. Preserve
  rejection of conflicting options before reading credentials.
- **Clarify ownership of connections.** Trace startup and shutdown through
  [BridgeHost](../src/RemoteAHP/BridgeHost.cs) and
  [WebSocketBridge](../src/RemoteAHP/Transport/WebSocketBridge.cs).
  Cover cancellation, upstream disconnects and loss of the optional
  Foundry registration socket. Check that both ends close without replay.
- **Make protocol code easier to review.** Separate message construction,
  response parsing and the lifetime of [Foundry registration](../src/RemoteAHP/Models/FoundryRegistration.cs).
  Keep shared wire names and limits in one place. Document why the host
  needs a persistent registration socket.
- **Keep tests outside production.** Extend the [external checks](../tests/Bridge/)
  and [CLI suite](../tests/check.cs) for each change. Keep the
  [trial bridge](../trial/Bridge/) opt-in. Verify native packages and
  extracted VSIX files on macOS ARM64, Windows x64 and both Linux targets.

## Prove interoperability

The [standalone test](validation.md#standalone-agent-host) negotiates AHP,
pings a local VS Code Agent Host and discovers its agents without Azure
credentials. The next milestone is a complete tool approval.

1. Run a headless client against a host with a configured model. Discover
   the bridge first through a [private pipe](connect.md#private-pipe), then
   through an [endpoint file](connect.md#endpoint-file). Approve one command
   and verify the result without an installed IDE or Foundry registration.
2. Repeat against an independent server over WSS on another sandbox
   platform. Record the authentication method, AHP version, capabilities
   and tool result. Document any gateway requirements for
   [other identity providers](architecture.md#other-identity-providers).
3. Compare the IDE and headless client on the same host. Change the
   agent and model provider separately so failures can be isolated.

## Verify private Azure access

- From a [managed Windows desktop](platforms.md#windows-vdi), verify
  corporate sign-in, private DNS and a full turn over TCP 443 without ACI.
- Repeat from a [privately routed Azure VM](connect.md#direct-managed-identity-on-an-azure-vm)
  with managed identity. Confirm that ingress and the Agent Host each
  reject missing or invalid credentials.
- Run two sessions with separate checkouts. Swap their host tokens and
  verify rejection. Revoke access during a live session and record when
  it takes effect. Exercise reconnects and token expiry during a long turn.

## Publish a reproducible Azure example

Extract a direct, relay-free example from the [trial](../trial/README.md)
into `examples/dotnet-foundry/`. Publish a versioned OCI image with the
.NET SDK and Agent Host. Automate provisioning, evidence collection and
cleanup on a fresh deployment.

```mermaid
flowchart LR
    Client["AHP client"] -->|Loopback| Bridge["remote-ahp"]
    Bridge -->|WSS and Entra| Ingress["ACA private ingress"]
    Ingress --> Host["Agent Host"]
    Host --> Workspace[".NET workspace"]
    Host -->|Managed identity via ACA egress| Foundry["Private Foundry"]
```

Use the existing fixture as the acceptance test. After one approval,
`dotnet test --no-restore --filter AnonymousGet` must run once. The agent
should report expected HTTP 401, actual HTTP 200 and exit code 1. Confirm
the sandbox identity in Foundry logs and verify removal of temporary
resources and credentials.

[Project overview](../README.md) · [Architecture and access boundaries](architecture.md)
