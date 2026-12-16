# aca-tunnel

Tunnel SSH into **Azure Container Apps (ACA) Sandboxes** without opening
port 22 or enabling sandbox ingress. Use **OpenSSH** from a terminal or
**VS Code Remote – SSH**. Your local `ProxyCommand` wrapper pipes SSH bytes
through this Python library. The [Agents window](#what-about-the-agents-window)
can use the same wrapper.

![VS Code Remote – SSH runs OpenSSH, which exchanges bytes with the ProxyCommand wrapper over stdin and stdout. The wrapper calls aca-tunnel to reach ACA exec over WSS. The remote bridge connects to the OpenSSH server inside the sandbox.](docs/ssh-path.svg)

## From VS Code to the sandbox with OpenSSH

1. **Select an SSH host.** In the VS Code editor, run **Remote-SSH: Connect
   to Host…** and choose a configured alias such as `aca-dev`. The extension
   runs your local OpenSSH client, the same `ssh` you can use in a terminal.
2. **OpenSSH starts your wrapper.** It reads the `ProxyCommand` for that
   alias in `~/.ssh/config`, writes SSH bytes to the wrapper’s **stdin**
   and reads replies from **stdout**. Those pipes carry the SSH connection.
3. **The wrapper calls `aca-tunnel`.** The ACA adapter opens one outbound
   secure WebSocket (WSS) on port 443 and sends the Python bridge and command
   in the exec start message. The bridge starts the sandbox's SSH server
   (`sshd`) for this connection.
4. **Open the remote project.** VS Code connects to the VS Code Server
   through SSH. Use the editor’s Chat view to work with an agent in that
   workspace while keeping OpenSSH as the client.

| Component | Where it runs | What it does |
| --- | --- | --- |
| [Stream core](aca_tunnel/core.py) · `run_exec` | Workstation | Moves bytes in both directions, keeps stderr separate and returns the command’s exit status. |
| [ACA adapter](aca_tunnel/providers/aca.py) · `AcaExec` | Same Python process | Uses your credential to open the ACA exec stream and translates between ordinary bytes and ACA messages. |
| [Python bridge](aca_tunnel/bridge.py) | Sandbox | Connects ACA’s raw terminal (PTY) to the command’s stdin, stdout and stderr pipes. |

### Why does the sandbox need `sshd`?

**`ssh` is the OpenSSH client. `sshd` is the OpenSSH server.** It presents the
sandbox's host key, checks the user's SSH credentials and lets VS Code
run commands as that user. The bridge just moves bytes between the two.

The `d` stands for *daemon*, but you don't need a server running all the
time. With `sshd -i`, the bridge starts one server process per connection
and hands it two pipes. It reads SSH bytes from stdin and writes replies
to stdout. **Port 22 can stay closed.** The optional `-e` flag sends logs
to stderr so they stay out of the SSH stream.

Your image needs a configured OpenSSH server (often packaged as
`openssh-server`) for this use case. You can [run ordinary commands](#try-the-adapter-with-a-small-command)
through ACA exec without installing an SSH server.

### Connect the host alias to your wrapper

Here is an example entry for `~/.ssh/config`. Replace the user, key and
absolute paths with your own. The wrapper in this example targets one
running sandbox. Verify its SSH host key through a trusted channel and
record it under `aca-dev` in `~/.ssh/known_hosts` first.

```sshconfig
Host aca-dev
    User vscode
    IdentityFile ~/.ssh/aca-dev
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/venv/bin/python /absolute/path/to/aca_proxy.py
```

You supply the local `aca_proxy.py` wrapper. After it loads the target,
sandbox ID and credential, it connects the pipes to `aca-tunnel`.

```python
from aca_tunnel import run_exec
from aca_tunnel.providers.aca import AcaExec

remote = AcaExec(target, sandbox_id, credential)
raise SystemExit(run_exec(remote, "exec /usr/sbin/sshd -i -e"))
```

Omitting the stream arguments connects `run_exec` to the wrapper’s standard
streams. **Keep stdout exclusively for SSH bytes.** Send diagnostics to
stderr and complete interactive Azure sign-in before connecting. Adjust
the server path or configuration for your image.

Check the alias with `ssh -G aca-dev` and test the transport with
`ssh aca-dev pwd`. Then choose `aca-dev` in
[VS Code Remote – SSH](https://code.visualstudio.com/docs/remote/ssh).
If you have several SSH clients installed, set `remote.SSH.path` in VS Code
to the absolute path of your OpenSSH `ssh` executable.

## What about the Agents window?

In the [desktop Agents window](https://code.visualstudio.com/docs/agents/run/remote-agent-sessions#_connect-via-ssh),
choose **New Session → Environment → SSH**, select `aca-dev` and pick the
remote project folder. VS Code starts or reuses an Agent Host there.

The Agents window uses OpenSSH’s `ssh -G` to read the host configuration,
then its own **`ssh2`** library speaks SSH through the same `ProxyCommand`.
Both clients work with the same OpenSSH server. The `remote.SSH.path`
setting applies to the editor extension. If you need OpenSSH for the
connection itself, use Remote – SSH with the editor’s Chat view.

![The desktop Agents window exchanges messages with a remote Agent Host over SSH. The local ssh2 client uses the same wrapper and ACA connection as OpenSSH.](docs/agent-session.svg)

See [how the Agents window uses the pipes](docs/transports.md#the-vs-code-agents-window).
The standalone transport has been tested locally. A live VS Code Agents
session on ACA remains unverified.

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
WebSocket with a raw PTY. The [SSH integration](tests/test_transport_integration.py)
uses temporary keys and `sshd -i`. Some checks skip if loopback, OpenSSH
or login PTYs are unavailable.
These tests need no Azure sign-in. Live Azure validation of the standalone
package is still pending. See [source recovery and validation limits](docs/provenance.md).

The current adapter uses streaming exec. The [comparison with wstunnel](docs/transports.md)
explains the trade-offs and the tests still needed before choosing between them.
