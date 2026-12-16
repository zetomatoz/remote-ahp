# aca-tunnel

Tunnel SSH into **Azure Container Apps (ACA) Sandboxes** without exposing
port 22 or enabling sandbox ingress. `aca-tunnel` is a Python library that
carries SSH traffic over the ACA streaming exec API using a single
authenticated WebSocket connection over TLS (WSS).

For SSH, an OpenSSH `ProxyCommand` wrapper can use the library to start
`sshd -i` inside an existing sandbox and pass bytes between the client and
server. For other remote commands, the same transport preserves binary
stdin and stdout, keeps stderr separate and returns the command's exit status.

The choice between streaming exec and a separate wstunnel service remains
open. See [transport options and evaluation](docs/transports.md).

## Install from the local checkout

Use Python 3.10 or newer on macOS or Linux. The standard-library core installs
with `python -m pip install .`. For ACA, add the two network dependencies
(`websockets` and `truststore`) with the following command.

```sh
python -m pip install '.[aca]'
```

The caller supplies a running sandbox, an authorized credential with
`get_token(scope).token`, and the remote command. The library has no Azure
SDK or CLI dependency. Your application owns credential acquisition, sandbox
lifecycle and any SSH configuration.

## Use the ACA adapter

```python
from io import BytesIO

from aca_tunnel import Target, run_exec
from aca_tunnel.providers.aca import AcaExec


def round_trip(subscription_id, resource_group, group, region, sandbox_id, credential):
    target = Target(subscription_id, resource_group, group, region)
    remote = AcaExec(target, sandbox_id, credential)
    output, errors = BytesIO(), BytesIO()
    status = run_exec(remote, "cat", stdin=BytesIO(b"hello\x00\xff"),
                      stdout=output, stderr=errors)
    return status, output.getvalue(), errors.getvalue()
```

For a caller that already starts an SSH server on stdio, pass its existing
command and omit the streams. The default streams are the local process's
binary standard streams. Keep diagnostics off stdout. SSH authentication and
host-key verification remain with the SSH client and server.

The sandbox image needs `/bin/sh`, `stty`, and `python3` with its standard
library, plus the command being executed. The adapter sends the bundled
[bridge source](aca_tunnel/bridge.py) in the exec start message on each
connection. No bridge installation is required in the image. SSH additionally
needs a configured server such as `sshd -i` at the intended destination.

## Integrate existing callers

The pinned no-Devsy launcher imports `aca_exec.transport.run_command`. That
entry point and its original four positional arguments remain available.
Configs without `api_version` use `2026-02-01-preview`. A target can override
it explicitly. The compatibility entry point uses the same implementation
as `aca_tunnel.run_command`.

```python
from aca_exec.transport import run_command


def proxy(state, sandbox_id, credential, remote_command):
    return run_command(state, sandbox_id, credential, remote_command)
```

The original checkout contains its own `aca_exec` package. When integrating,
use an explicit `from aca_tunnel import run_command` import or verify which
package Python resolved before testing. Keep the existing caller's routing,
including any `docker exec -i` prefix. The library never selects a container.

For the standalone prototype, change imports from `aca_connect` to
`aca_tunnel`. The transport signatures remain available. This distribution
does not install the prototype's CLI, login, profiles, provisioning, Docker
setup, editor integration or lifecycle helpers.

## Stream contract

The [core](aca_tunnel/core.py) accepts an `ExecProvider` whose `open(command)`
context yields an `ExecSession`. The provider translates its own wire protocol.
A native binary provider can pass bytes directly. Only the ACA adapter needs
the terminal framing in this implementation.

- Emit `ready` once before stdout or exit. Startup diagnostics can use stderr.
- Send stdin concurrently with receiving output. `close_stdin()` signals EOF
  while output remains readable. Finish with one `exit` event carrying 0–255.
- Use `io.BytesIO` or an exclusively owned POSIX file descriptor for input.
  Outputs must report bytes written and support `flush()`. Caller streams stay open.
- `abort()` must safely unblock both directions. The provider owns connection
  teardown. A disconnect without a child exit status is an error. Commands
  are never automatically replayed.

The default readiness limit is 45 seconds after opening a session. ACA's open
and close limits default to 30 and 3 seconds. These do not bound credential
acquisition or the total running time of a command.

## Local checks

```sh
uv run --extra aca python -m pytest -q
uv run ruff check .
uv build
```

The suite uses fake ACA messages, real child processes and a loopback
WebSocket with a raw PTY. The SSH integration uses temporary keys and
`sshd -i`. Some checks skip if loopback, OpenSSH or login PTYs are unavailable.
These tests need no Azure sign-in. See [source recovery and validation
limits](docs/provenance.md) before using the package with a live sandbox.
