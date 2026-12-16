# Private wstunnel and ACA streaming exec

**SSH defaults to private wstunnel.** Choose `--transport aca-exec` explicitly
for SSH through the sandbox management API. A failed private connection
stops there. The Python command APIs keep their existing exec behavior.

| Decision | Private wstunnel | ACA streaming exec |
| --- | --- | --- |
| Entry point | `aca-tunnel --session fix --sessions-file <path>` | `aca-tunnel --transport aca-exec` with the sandbox target |
| Destination | Entra-protected sandbox HTTP ingress via a private endpoint | Regional ACA management API |
| Remote process | wstunnel server and a listening `sshd` on loopback | Shell, raw PTY, Python bridge and a command such as `sshd -i` |
| Authorizes the connection | Sandbox port policy checks the Entra principal | ACA checks permission to run exec |
| Carries | One SSH byte stream per proxy invocation | Command stdin, stdout, stderr and exit status |

## Private SSH through wstunnel

Use the [named SSH aliases](../README.md#connect-the-host-alias-to-your-wrapper)
and a [verified local map](sessions.md). This example selects `fix`.

```sshconfig
ProxyCommand /absolute/path/to/aca-tunnel --session fix --sessions-file /absolute/path/to/sessions.json
```

For diagnostics, the direct `--host <verified-FQDN> --ip <private-IP>`
form bypasses the session map. Both forms use the same private adapter.

![The private client checks DNS and TLS, connects through Private Link and passes the Entra gate before the sandbox relays to loopback SSH.](ssh-path.svg)

1. The [proxy](../aca_tunnel/providers/wstunnel.py) checks that DNS resolves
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

[Chisel](https://github.com/jpillora/chisel#features) can multiplex several
tunnel endpoints over one TCP connection. It uses SSH internally to secure
the tunnel. An OpenSSH login through it would still need its own SSH server
and user authentication. Chisel is outside this implementation.

This proxy uses [wstunnel 11.1.0](https://github.com/erebe/wstunnel/tree/v11.1.0)
with a single `stdio://127.0.0.1:2222` mapping. Within that connection, SSH
can carry multiple sessions and permitted forwarding channels
([RFC 4254, section 5](https://www.rfc-editor.org/rfc/rfc4254#section-5)).
The wstunnel destination rule limits the first hop to `sshd`. SSH server
policy controls which channels a user can open beyond that hop.

## ACA streaming exec

```text
local binary streams → run_exec → AcaExec → authenticated WSS /exec/stream
    → sandbox raw PTY → bundled Python bridge → child process pipes
```

Choose this route when the sandbox has no ingress and the caller is
authorized to run commands. The [CLI](../aca_tunnel/cli.py) needs the
`[aca]` extra and a signed-in Azure CLI. Run `aca-tunnel --transport aca-exec --help`
for the subscription, resource group, sandbox group, region and sandbox ID
arguments. The SSH command starts `/usr/sbin/sshd -i -e` on the sandbox host.
It does not select a nested container.

Existing `run_exec(AcaExec(...), ...)`,
`aca_tunnel.run_command` and `aca_exec.transport.run_command` callers
continue to use it. The following diagram depicts **exec only**.

![SSH over ACA exec uses a Python bridge and sshd in stdio mode.](exec-ssh.svg)

The [adapter](../aca_tunnel/providers/aca.py) asks the caller's credential
for a token scoped to `https://dynamicsessions.io/.default`. It connects to
the regional ACA management host with certificate verification and sends the
bearer token in the WebSocket upgrade header. The network must allow
long-lived WebSockets to that host.

A single start message requests a terminal and runs `/bin/sh`. The shell
uses `stty raw -echo` and launches `python3 -u -c` with the encoded
[bridge](../aca_tunnel/bridge.py). The bridge starts the supplied command
through a shell with separate pipes. Only pass commands you trust.
For SSH, `sshd -i` reads and writes the SSH connection on those pipes.

The outer ACA JSON messages carry Base64 data. The inner line-framed JSON
protocol encodes binary data again and distinguishes readiness, stdin EOF,
stdout, stderr and child exit status. This path depends on the preview API
and the remote terminal behavior.

The upstream [CLI observations](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/no-devsy/README.md#L31-L38)
cover `aca 1.0.0-preview.5`. Its one-shot `sandbox exec` help showed no
raw stdio mode. The upstream team observed immediate stdin EOF without a PTY.
These findings apply to that version.

## Which SSH client does VS Code use?

The [Remote – SSH extension](https://code.visualstudio.com/docs/remote/ssh)
can run the local OpenSSH client. Check `ssh -V` and `command -v ssh` on
macOS or Linux. Set [`remote.SSH.path`](https://code.visualstudio.com/docs/remote/troubleshooting#_installing-a-supported-ssh-client)
to select an executable for the editor extension.

An earlier **exec-only** check used OpenSSH 10.0p2 and Node.js `ssh2` 1.16.0
separately with the original wrapper, temporary keys and the
[loopback ACA fixture](../tests/test_transport_integration.py). Both returned
65,536 bytes, separate stderr and exit status 7. See [validation limits](provenance.md#what-the-evidence-covers).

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

See the [Exec command API and protocol diagrams](exec.md) for the alternative.

## Controlled comparison

For comparable results, use the same approved SSH workload, image and
keepalive policy on both paths. Test host-key rejection, paced and unpaced
1 MiB transfers, idle sessions, interruptions, reconnects and cleanup.
Record latency, throughput, CPU, bytes transferred and cost. Separately test
exec's command semantics with the [binary fixture](../tests/test_transport_integration.py),
including EOF, separate stderr and exit status 7.
