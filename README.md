# aca-tunnel

Tunnel SSH into **Azure Container Apps (ACA) Sandboxes** without opening
port 22 or enabling sandbox ingress. This Python library carries SSH bytes
and other command streams over one outbound secure WebSocket (WSS) to the
ACA exec API.

![SSH bytes travel from OpenSSH through the local core and ACA adapter, over port 443 to the ACA exec API, then through the sandbox bridge to sshd.](docs/ssh-path.svg)

## How SSH reaches the sandbox

OpenSSH starts your `ProxyCommand` wrapper. The wrapper calls `aca-tunnel`
with a command that starts `sshd -i` in the sandbox. The `-i` flag tells
the SSH server to use stdin and stdout for this connection. **That’s why
the sandbox can keep port 22 closed.**

| Component | Where it runs | What it does |
| --- | --- | --- |
| [Stream core](aca_tunnel/core.py) · `run_exec` | Workstation | Moves bytes in both directions, keeps stderr separate and returns the command’s exit status. |
| [ACA adapter](aca_tunnel/providers/aca.py) · `AcaExec` | Same Python process | Uses your credential to open the ACA exec stream and translates between ordinary bytes and ACA messages. |
| [Python bridge](aca_tunnel/bridge.py) | Sandbox | Connects ACA’s raw terminal (PTY) to the command’s stdin, stdout and stderr pipes. |

The adapter sends the bridge source and command **once per connection**.
The same WebSocket carries all subsequent traffic. ACA checks the Microsoft
Entra token for permission to run commands. OpenSSH still verifies the host
key and authenticates the SSH user.

## Try the adapter with a small command

Use Python 3.10 or newer on macOS or Linux. From the checkout, install the
ACA adapter’s two network dependencies, `websockets` and `truststore`.

```sh
python -m pip install '.[aca]'
```

The core alone installs with `python -m pip install .` and uses the standard
library. Neither installation requires the ACA CLI or an Azure SDK.

- **Your application** supplies a running sandbox, a credential that supports
  `get_token(scope).token` and a trusted shell command. The network must allow
  long-lived WebSocket connections to ACA.
- **The sandbox image** needs `/bin/sh`, `stty`, `python3` with its standard
  library and the command you want to run. The image can omit `aca-tunnel`.

Start with `wc -c` to count two bytes, including a zero byte. This exercises
the entire transport without requiring an SSH server.

```python
from io import BytesIO

from aca_tunnel import Target, run_exec
from aca_tunnel.providers.aca import AcaExec


def count_bytes(subscription_id, resource_group, group, region, sandbox_id, credential):
    target = Target(subscription_id, resource_group, group, region)
    remote = AcaExec(target, sandbox_id, credential)
    output, errors = BytesIO(), BytesIO()
    status = run_exec(
        remote, "wc -c", stdin=BytesIO(b"\x00\xff"), stdout=output, stderr=errors
    )
    if status:
        raise RuntimeError(status, errors.getvalue())
    return int(output.getvalue())  # 2
```

### Follow the two bytes

![The adapter sends the two bytes as AP8=, then signals end of input. The bridge sends the count back as Mgo= and reports exit status zero.](docs/exec-session.svg)

Read from top to bottom. The right side shows the bridge messages inside
the ACA stream, with the outer ACA envelope omitted. `AP8=` is Base64 for
the two input bytes. **Closing stdin leaves the return path open.** Now
`wc -c` can finish counting and send back `2` followed by a newline (`Mgo=`).

### Use the same adapter for SSH

In your wrapper, pass the command for your configured SSH server to
`run_exec(remote, sshd_command)`. Omitting the stream arguments connects
the command to the wrapper’s binary standard streams. Keep diagnostics on
stderr so that stdout contains only SSH bytes. You supply the wrapper, SSH
keys and server configuration. The [OpenSSH integration test](tests/test_transport_integration.py)
shows a complete loopback example with temporary keys.

## Why separate the adapter from the core?

In the example above, `remote` is the adapter. It’s a Python object in
your program. To reach another platform, you could pass a different object
to `run_exec` and keep the same code for reading and writing bytes.

![The same run_exec interface accepts the included ACA adapter or an in-memory test provider. A Kubernetes exec adapter is shown as a hypothetical extension.](docs/providers.svg)

**ACA is the only remote provider included.** The [in-memory provider](tests/test_core.py)
exercises the same core in tests without Azure, a PTY or the bridge.
A new provider with native binary streams could do the same.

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

## Implement a provider

Implement [`ExecProvider.open(command)`](aca_tunnel/core.py) as a context
manager that yields an `ExecSession`.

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
These tests need no Azure sign-in. Live Azure validation of the standalone
package is still pending. See [source recovery and validation limits](docs/provenance.md).

The current adapter uses streaming exec. The [comparison with wstunnel](docs/transports.md)
explains the trade-offs and the tests still needed before choosing between them.
