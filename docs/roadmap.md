# Remote - AHP roadmap

A developer should be able to change editors, agents or sandbox providers
without changing how the client connects. Keep the bridge small enough to
ship as one native executable and keep provider-specific authentication
out of the [WebSocket forwarding path](architecture.md#supported-destinations).

## Where we are

| Scope | What works | What remains open |
| --- | --- | --- |
| [CLI 0.2.0](https://github.com/zetomatoz/remote-ahp/releases/tag/v0.2.0) and [VS Code extension](https://marketplace.visualstudio.com/items?itemName=zetomatoz.remote-ahp) | Named ACA workspaces and direct WebSocket URLs. The extension bundles the native bridge. | A full turn against an independently implemented AHP server. |
| [Default public demo](../demos/vscode-aca/) | Offline provisioning and transport checks. | Validate direct public endpoints with a live turn. |
| [Private ACA and Foundry demo](validation.md#live-private-aca-and-foundry-demo) | VS Code approved a command and received the expected test failure. Foundry attributed inference to the sandbox identity. | The Mac used a temporary ACI relay. Direct access from a corporate network still needs a live test. |
| [Source tree](validation.md#running-checks-from-this-checkout) | The packaged bridge runs without the self-test server or ACI relay code. Tests and demo tools have separate entry points. | Release the cleanup after package and live validation. |

## Validate the default demo on public endpoints

The [VS Code and ACA demo](../demos/vscode-aca/) defaults to direct public
ingress and public Foundry inference. The [private networking variant](../demos/vscode-aca/private-networking/)
keeps the ACI hop for machines outside the VNet. Both use the same
[ACA controller](../demos/shared/aca/Controller/) and [fixture](../demos/shared/fixture/).

1. Create a fresh public sandbox group, Foundry deployment and identity.
   Verify the group metadata, Entra port policy and identity binding against
   Azure. Automate this foundation separately from the private Bicep templates.
2. Run a complete turn without ACI, private DNS or a VNet connection.
   Verify the missing and invalid credential checks. After one approval,
   `dotnet run --no-build -- --treenode-filter '/*/*/*/AnonymousGet'` must
   run once. Expect HTTP 401, actual 200 and exit code 2.
3. Confirm the sandbox identity in Foundry logs and the removal of the sandbox
   and host key. Record cost and setup time before scheduling repeat runs.
   Keep live provisioning separate from offline checks on each push.
4. Publish a versioned OCI image with the .NET SDK and Agent Host to reduce
   bootstrap downloads. Evaluate public ACA support in the packaged client
   separately, preserving explicit private IP pinning for existing maps.

## Vary one component at a time

- **Docker Sandboxes** — Keep the VS Code Agent Host and .NET fixture.
  Replace ACA lifecycle and ingress with a Docker workspace and a reachable
  AHP WebSocket. Document model credentials independently of ACA egress.
- **Another agent harness** — Keep the ACA sandbox and network configuration.
  Swap Copilot CLI for another harness available through a compatible AHP
  host. Verify agent discovery, model configuration, permissions and the same
  approved command. The current model registration is Copilot-specific.
- **Another client** — Repeat the same approval with a headless client and
  compare results with VS Code.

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
  run outside the shipped executable. The [demo tools](../demos/vscode-aca/README.md)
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

[Project overview](../README.md) · [Architecture and access boundaries](architecture.md)
