# Remote AHP demos

Start with [VS Code and ACA Sandboxes](vscode-aca/). Both variants use VS Code
Agents, a remote Agent Host with Copilot CLI, and a .NET test that fails in
a predictable way. The demo executable lives outside the shipped client.

| Demo | Ingress | Inference | Evidence |
| --- | --- | --- | --- |
| [Default](vscode-aca/) | Direct WSS to a public ACA endpoint with Entra and a host token | Public Foundry endpoint with managed identity | [Live public ingress and inference](../docs/validation.md#public-endpoints) |
| [Private networking](vscode-aca/private-networking/) | ACI relay into the VNet, then private ACA ingress | Private Foundry endpoint with managed identity | [Earlier desktop runs](../docs/validation.md), simulated regression tests |

Use a dedicated environment. Neither variant changes the network access
of existing resources. Finish any runs started with an older checkout using
that checkout's cleanup command before switching. The new controller uses
the `demo` ownership label and checks the `acaTaskDemo` tag on both the
Foundry account and the user-assigned identity.

## Adding another demo

- Put the runnable example in its own directory beside `vscode-aca/`.
  Keep host installation, startup and bootstrap download permissions there.
- For another ACA host, reuse the [controller](shared/aca/Controller/),
  [demo bridge](shared/aca/Bridge/) and [sandbox manifest](shared/aca/sandbox.yaml).
  Run from the demo directory. Supply `bootstrap-hosts.txt` with one allowed
  host per line, `setup.sh` to prepare the fixture and invoke `stage-host.sh`,
  and `start.sh` to start the host on port 8080 and print `Agent Host ready`.
  Private mode also calls `resolve.sh HOST` to check DNS from the workspace.
- For other providers, reuse the [fixture](shared/fixture/) with the root
  [package versions](../Directory.Packages.props). Set `REMOTE_AHP_DEMO=1`
  only in the isolated workspace. Use the [direct URL path](../docs/connect.md)
  for hosts with a compatible WebSocket handshake.
- The [process runner](shared/DemoCommand.cs) is shared by demo tools.
  Keep provider lifecycle and relays out of the shipped client. The current
  Foundry model registration targets Copilot CLI. Verify model setup independently
  when changing harnesses.

See the [roadmap](../docs/roadmap.md) for planned provider and harness changes.
