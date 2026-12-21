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

## C# maintenance

- [ConnectCommand](../src/RemoteAHP/Commands/ConnectCommand.cs) selects one
  destination and one endpoint delivery method before reading credentials.
- [BridgeHost](../src/RemoteAHP/BridgeHost.cs) owns the local listener and
  optional model registration. [WebSocketBridge](../src/RemoteAHP/Transport/WebSocketBridge.cs)
  handles each client independently and allows the peer to acknowledge a close.
- The [registration client](../src/RemoteAHP/Transport/JsonRpcClient.cs) correlates
  replies. [Foundry registration](../src/RemoteAHP/Models/FoundryRegistration.cs)
  holds a separate socket so the model stays available across editor connections.
- [Bridge checks](../tests/RemoteAHP.IntegrationTests/Bridge/) and [CLI checks](../tests/RemoteAHP.IntegrationTests/Cli/CliTests.cs)
  run outside the shipped executable. The [trial tools](../trial/README.md)
  share their own process runner and stay outside the shipped client.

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
`dotnet run --no-build -- --treenode-filter '/*/*/*/AnonymousGet'` must run once. The agent
should report expected HTTP 401, actual HTTP 200 and exit code 2. Confirm
the sandbox identity in Foundry logs and verify removal of temporary
resources and credentials.

[Project overview](../README.md) · [Architecture and access boundaries](architecture.md)
