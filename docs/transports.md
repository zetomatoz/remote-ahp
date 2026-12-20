# Private SSH through wstunnel

This is the explicit OpenSSH fallback. [AHP](ahp.md) is the default. In both
direct and named SSH commands use `--transport wstunnel`.

Use the [named SSH aliases](connect.md#configure-ssh)
and a [verified local map](sessions.md). This example selects `fix`.

```sshconfig
ProxyCommand /absolute/path/to/aca-tunnel --transport wstunnel --session fix --sessions-file /absolute/path/to/sessions.json
```

For diagnostics, the direct `--host <verified-FQDN> --ip <private-IP>`
form bypasses the session map. Both forms use the same private adapter.

![The private client checks DNS and TLS, connects through Private Link and passes the Entra gate before the sandbox relays to loopback SSH.](ssh-path.svg)

1. The [shared ingress check](../aca_tunnel/ingress.py) verifies that DNS resolves
   the sandbox hostname only to the expected private IPv4 address before
   requesting a token. The workstation needs private DNS, a route to that
   IP and an existing Azure CLI sign-in. The Azure test client uses
   `--identity` with its managed identity's client ID instead.
2. The client connects to the pinned address and verifies TLS against the
   hostname. ACA checks the Entra bearer for `https://auth.adcproxy.io` on
   the WebSocket upgrade. The proxy passes the header to wstunnel through an
   unlinked file descriptor. Keep credentials out of SSH configuration.
3. The [server policy](../experiments/private-ingress/restrictions.yaml)
   permits only forward TCP to loopback port 2222. Keep the server behind
   authenticated ingress. SSH independently verifies the pinned host key
   and authenticates the remote user.

The [live trial](../experiments/private-ingress/SSH.md) used a private Azure
Container Instance and a manually started .NET child. The [Mac trial](../experiments/private-ingress/MAC.md) added an encrypted
public connection to the temporary client and attached the Agents window.
Direct private routing from the Mac remains untested. The SSH stream bypasses Microsoft Dev
Tunnels. Human sign-in and token renewal can still require public identity
services. A private endpoint alone cannot establish full network isolation.

### Multiple endpoints and SSH channels

This proxy uses [wstunnel 11.1.0](https://github.com/erebe/wstunnel/tree/v11.1.0)
with a single `stdio://127.0.0.1:2222` mapping. Within that connection, SSH
can carry multiple sessions and permitted forwarding channels
([RFC 4254, section 5](https://www.rfc-editor.org/rfc/rfc4254#section-5)).
The wstunnel destination rule limits the first hop to `sshd`. SSH server
policy controls which channels a user can open beyond that hop.

## Which SSH client does VS Code use?

The [Remote – SSH extension](https://code.visualstudio.com/docs/remote/ssh)
can run the local OpenSSH client. Check `ssh -V` and `command -v ssh` on
macOS or Linux. Set [`remote.SSH.path`](https://code.visualstudio.com/docs/remote/troubleshooting#_installing-a-supported-ssh-client)
to select an executable for the editor extension.

## The VS Code Agents window

In VS Code 1.145.1, the Agents window
[runs `ssh -G`](https://github.com/microsoft/vscode/blob/1.145.1/src/vs/platform/agentHost/node/sshRemoteAgentHostService.ts#L1423-L1435)
to resolve the host alias. It then
[launches the configured `ProxyCommand`](https://github.com/microsoft/vscode/blob/1.145.1/src/vs/platform/agentHost/node/sshRemoteAgentHostService.ts#L1764-L1799)
and gives its own `ssh2` client the proxy's
[two-way stream](https://github.com/microsoft/vscode/blob/1.145.1/src/vs/platform/agentHost/node/sshProxyCommand.ts#L59-L86).
Keep stdout dedicated to SSH bytes and diagnostics on stderr.

Once SSH connects, VS Code
[finds or starts an Agent Host](https://github.com/microsoft/vscode/blob/1.145.1/src/vs/platform/agentHost/node/sshRemoteAgentHostService.ts#L931-L984).
Its [WebSocket runs inside an SSH channel](https://github.com/microsoft/vscode/blob/1.145.1/src/vs/platform/agentHost/node/sshRemoteAgentHostService.ts#L593-L632).
On a privately routed workstation the local wstunnel client carries this channel.
In the [Mac trial](../experiments/private-ingress/MAC.md) the wstunnel client and
session map ran on ACI instead.
The outer connection checks Entra access to the sandbox port. The inner
SSH connection authenticates the server and the SSH user independently.

![Direct private workstation path with agent messages inside SSH, carried by a private WSS connection.](agent-channels.svg)

The [probe account](../experiments/private-ingress/sshd_config) permits
only three fixed commands and disables forwarding and terminals. It cannot
start an editor or Agent Host. Leave its restrictions intact.

With a separately approved developer account and writable workspace,
check `ssh -G aca-fix`, then `ssh aca-fix pwd` and Remote – SSH. Independently
choose the [SSH environment in the desktop Agents window](https://code.visualstudio.com/docs/agents/run/remote-agent-sessions#_connect-via-ssh).
Verify the remote folder, process identity, build, edit and reconnect.
An attachment to an existing child and a VS Code-managed Dev Container
require [separate checks](../experiments/private-ingress/SSH.md#workstation-and-agents-acceptance-still-required).
