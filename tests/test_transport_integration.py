"""Local ACA-protocol stand-in; actual WebSocket, raw PTY, bridge and OpenSSH.

Only this loopback fixture removes TLS. Production transport always verifies TLS.
This does not establish compatibility with the live Azure service.
"""
import base64
from contextlib import contextmanager
import errno
import io
import json
import os
from pathlib import Path
import pty
import pwd
import select
import shlex
import shutil
import subprocess
import sys
import threading
from types import SimpleNamespace

import pytest
from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

import aca_tunnel
from aca_tunnel.providers import aca


@contextmanager
def loopback_exec(command, *, chunk_size=173):
    """Serve one fixed fixture command over a local ACA-style WebSocket."""
    expected = ["/bin/sh", "-c", aca.bridge_command(command)]
    server_errors = []

    def handler(ws):
        proc = None
        master = None
        try:
            assert ws.request.headers["Authorization"] == "Bearer loopback-test-token"
            start = json.loads(ws.recv())["start"]
            assert start["tty"] is True and start["stdin"] is True
            assert [start["command"], *start["args"]] == expected
            master, slave = pty.openpty()
            try:
                proc = subprocess.Popen(expected,
                                        stdin=slave, stdout=slave, stderr=subprocess.PIPE,
                                        start_new_session=True, bufsize=0)
            finally:
                os.close(slave)
            os.set_blocking(master, False)
            pending = bytearray()
            output_open = True
            stderr_open = True
            while output_open or stderr_open:
                try:
                    frame = json.loads(ws.recv(timeout=0.005))
                    assert frame["type"] == "stdin"
                    pending.extend(base64.b64decode(frame["data"], validate=True))
                except TimeoutError:
                    pass
                reads = ([master] if output_open else [])
                if stderr_open:
                    reads.append(proc.stderr.fileno())
                readable, writable, _ = select.select(reads, [master] if pending else [], [], 0.005)
                if writable:
                    try:
                        count = os.write(master, pending)
                        del pending[:count]
                    except BlockingIOError:
                        pass
                for fd in readable:
                    try:
                        data = os.read(fd, chunk_size)  # Intentionally split inner lines and SSH packets.
                    except OSError as exc:
                        if fd == master and exc.errno == errno.EIO:
                            data = b""
                        else:
                            raise
                    kind = "stdout" if fd == master else "stderr"
                    if data:
                        ws.send(json.dumps({"type": kind, "data": base64.b64encode(data).decode()}))
                    elif fd == master:
                        output_open = False
                    else:
                        stderr_open = False
            ws.send(json.dumps({"type": "exit_code", "exitCode": proc.wait(timeout=3)}))
        except ConnectionClosed:
            pass  # A successful client closes after the inner subprocess status.
        except Exception as exc:
            server_errors.append(exc)
        finally:
            if proc is not None:
                if proc.poll() is None:
                    proc.terminate()
                proc.wait(timeout=3)
                proc.stderr.close()
            if master is not None:
                os.close(master)

    try:
        listener = serve(handler, "127.0.0.1", 0)
    except PermissionError:
        pytest.skip("This runner forbids local network sockets")
    with listener as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        port = server.socket.getsockname()[1]
        try:
            yield port
        finally:
            server.shutdown()
            thread.join(timeout=5)
            assert not thread.is_alive()
            assert not server_errors, server_errors


def test_one_mib_via_no_devsy_entry_point(monkeypatch):
    from aca_exec.transport import run_command

    cfg = SimpleNamespace(subscription_id="sub", resource_group="rg", sandbox_group="sg",
                          location="eastus2")
    credential = SimpleNamespace(get_token=lambda _: SimpleNamespace(token="loopback-test-token"))
    command = "cat; printf 'remote diagnostic' >&2; exit 7"
    connect, truststore, closed = aca._dependencies()
    payload = bytes(range(256)) * 4096
    output, errors = io.BytesIO(), io.BytesIO()
    with loopback_exec(command, chunk_size=65536) as port:
        def local_connect(url, **kwargs):
            assert url.startswith("wss://management.eastus2.azuredevcompute.io/")
            assert kwargs.pop("ssl").check_hostname
            return connect(f"ws://127.0.0.1:{port}", proxy=None, **kwargs)

        monkeypatch.setattr(aca, "_dependencies", lambda: (local_connect, truststore, closed))
        status = run_command(cfg, "test", credential, command, io.BytesIO(payload), output, errors)
    assert status == 7
    assert output.getvalue() == payload
    assert errors.getvalue() == b"remote diagnostic"


@pytest.fixture
def websocket_ssh_config(tmp_path):
    sshd = shutil.which("sshd") or "/usr/sbin/sshd"
    if not Path(sshd).is_file() or not shutil.which("ssh") or not shutil.which("ssh-keygen"):
        pytest.skip("OpenSSH client/server required for the loopback integration")
    for name in ("server", "client"):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(tmp_path / name)],
                       capture_output=True, check=True, timeout=10)
    user = pwd.getpwuid(os.getuid()).pw_name
    server_config = tmp_path / "sshd_config"
    server_config.write_text(
        f'HostKey "{tmp_path / "server"}"\n'
        f'AuthorizedKeysFile "{tmp_path / "client.pub"}"\n'
        f"AllowUsers {user}\n"
        "PubkeyAuthentication yes\nAuthenticationMethods publickey\n"
        "PasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\n"
        # Only the throwaway test keys live under a world-writable /tmp parent.
        "StrictModes no\nPermitRootLogin prohibit-password\nPrintMotd no\nPrintLastLog no\n"
    )
    syntax = subprocess.run([sshd, "-t", "-f", str(server_config)], capture_output=True, timeout=10)
    if b"Missing privilege separation directory" in syntax.stderr:
        pytest.skip("sshd privilege-separation directory unavailable")
    assert syntax.returncode == 0, syntax.stderr
    command = "exec " + shlex.join([sshd, "-i", "-e", "-f", str(server_config)])
    with loopback_exec(command) as port:
        proxy = tmp_path / "loopback_proxy.py"
        proxy.write_text(
            "import sys\nfrom types import SimpleNamespace\n"
            f"sys.path.insert(0, {str(Path(aca_tunnel.__file__).resolve().parents[1])!r})\n"
            "from aca_tunnel.core import run_exec\n"
            "from aca_tunnel.providers import aca\n"
            "from websockets.sync.client import connect\n"
            f"aca.websocket_url = lambda *_: 'ws://127.0.0.1:{port}'\n"
            "_, truststore, closed_error = aca._dependencies()\n"
            "local_connect = lambda url, **kw: connect(url, proxy=None, **{k:v for k,v in kw.items() if k != 'ssl'})\n"
            "aca._dependencies = lambda: (local_connect, truststore, closed_error)\n"
            "credential = SimpleNamespace(get_token=lambda scope: SimpleNamespace(token='loopback-test-token'))\n"
            f"sys.exit(run_exec(aca.AcaExec(None, 'test', credential), {command!r}))\n"
        )
        hosts = tmp_path / "known_hosts"
        hosts.write_text("aca-loopback " + (tmp_path / "server.pub").read_text())
        client_config = tmp_path / "ssh_config"
        # Keep SSH setup inside the fixture. No workstation config is touched.
        proxy_command = shlex.join([sys.executable, "-I", str(proxy)]).replace("%", "%%")
        client_config.write_text(
            f"Host aca-loopback\n    User {user}\n    ProxyCommand {proxy_command}\n"
            f'    IdentityFile "{tmp_path / "client"}"\n    UserKnownHostsFile "{hosts}"\n'
            "    StrictHostKeyChecking yes\n    IdentitiesOnly yes\n    ForwardAgent no\n"
        )
        yield client_config


def test_ssh_binary_eof_stderr_and_exit_through_websocket_pty_bridge(websocket_ssh_config):
    payload = bytes(range(256)) * 256
    command = "exec " + shlex.join([
        sys.executable, "-c", "import sys; data=sys.stdin.buffer.read(); "
        "sys.stdout.buffer.write(data); sys.stderr.buffer.write(b'model stderr\\x00\\xff'); sys.exit(37)",
    ])
    result = subprocess.run(["ssh", "-T", "-oBatchMode=yes", "-F", str(websocket_ssh_config),
                             "aca-loopback", command], input=payload, capture_output=True, timeout=30)
    assert result.returncode == 37, result.stderr.decode(errors="replace")
    assert result.stdout == payload
    assert b"model stderr\x00\xff" in result.stderr
    assert b"Traceback" not in result.stderr


def test_ssh_can_allocate_its_own_terminal_inside_bridge(websocket_ssh_config):
    result = subprocess.run(["ssh", "-tt", "-oBatchMode=yes", "-F", str(websocket_ssh_config),
                             "aca-loopback", "test -t 0 && test -t 1 && printf 'inner-tty-ok\\n'"],
                            input=b"", capture_output=True, timeout=30)
    if b"Attempt to write login records by non-root user" in result.stderr:
        pytest.skip("This sshd build requires root to allocate an SSH login PTY")
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    assert b"inner-tty-ok" in result.stdout
