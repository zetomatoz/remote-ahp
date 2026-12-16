import base64
import json
import os
import select
import shlex
import signal
import subprocess
import sys
import time
import tty
from contextlib import contextmanager

import pytest

from aca_tunnel import bridge
from aca_tunnel.providers import aca


def python_command(source):
    return "exec " + shlex.quote(sys.executable) + " -u -c " + shlex.quote(source)


@contextmanager
def running_bridge(command, *, stdin=subprocess.PIPE):
    proc = subprocess.Popen([sys.executable, "-u", bridge.__file__, command],
                            stdin=stdin, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, bufsize=0)
    try:
        assert read_line(proc) == aca.READY
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=5)
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None:
                stream.close()


def read_line(proc, timeout=5):
    deadline = time.monotonic() + timeout
    line = bytearray()
    while not line.endswith(b"\n"):
        remaining = deadline - time.monotonic()
        assert remaining > 0, "bridge output timed out"
        readable, _, _ = select.select([proc.stdout], [], [], remaining)
        assert readable, "bridge output timed out"
        byte = os.read(proc.stdout.fileno(), 1)
        if not byte:
            return bytes(line)
        line.extend(byte)
    return bytes(line)


def send(proc, frame):
    proc.stdin.write((json.dumps(frame) + "\n").encode())


def output_until_exit(proc):
    output, errors = bytearray(), bytearray()
    while True:
        frame = json.loads(read_line(proc))
        if frame["type"] == "exit_code":
            return bytes(output), bytes(errors), frame["exitCode"]
        assert frame["type"] in ("stdout", "stderr"), frame
        dest = output if frame["type"] == "stdout" else errors
        dest.extend(base64.b64decode(frame["data"], validate=True))


def test_real_subprocess_roundtrip_binary_stderr_eof_exit_status():
    data = bytes(range(256)) * 256
    source = ("import sys; data=sys.stdin.buffer.read(); "
              "sys.stdout.buffer.write(data); sys.stdout.buffer.flush(); "
              "sys.stderr.buffer.write(b'error\\x00\\xff\\n'); sys.exit(23)")
    with running_bridge(python_command(source)) as proc:
        for offset in range(0, len(data), 3072):
            send(proc, {"type": "stdin", "data": base64.b64encode(data[offset:offset + 3072]).decode()})
        send(proc, {"type": "closeStdin"})
        assert output_until_exit(proc) == (data, b"error\x00\xff\n", 23)
        assert proc.wait(timeout=5) == 0
        assert proc.stderr.read() == b""


def test_child_exits_without_waiting_for_client_stdin():
    with running_bridge("exit 17") as proc:
        assert output_until_exit(proc) == (b"", b"", 17)
        assert proc.wait(timeout=2) == 0


def test_close_stdin_then_pipe_eof_preserves_delayed_child_output():
    # A completed stdin stream can be closed while the command is still busy.
    with running_bridge("cat; sleep 0.05; printf 'done'; exit 7") as proc:
        send(proc, {"type": "closeStdin"})
        proc.stdin.close()
        assert output_until_exit(proc) == (b"done", b"", 7)
        assert proc.wait(timeout=3) == 0


def test_pty_disconnect_after_close_stdin_still_cancels_running_child():
    # A raw PTY hangup means the peer is gone, even if stdin was half-closed.
    # Keep stdout on a separate pipe so we can inspect the bridge's response.
    master, slave = os.openpty()
    with os.fdopen(master, "wb", buffering=0) as peer, os.fdopen(slave, "rb", buffering=0) as terminal:
        tty.setraw(slave)
        with running_bridge("cat; printf x; exec sleep 60", stdin=terminal) as proc:
            peer.write(b'{"type":"closeStdin"}\n')
            assert json.loads(read_line(proc)) == {"type": "stdout", "data": "eA=="}
            peer.close()
            assert proc.wait(timeout=3) == 125
            assert json.loads(read_line(proc))["type"] == "error"


def test_signal_exit_is_converted_to_shell_status():
    with running_bridge(python_command("import os,signal; os.kill(os.getpid(),signal.SIGTERM)")) as proc:
        assert output_until_exit(proc)[2] == 128 + signal.SIGTERM


@pytest.mark.parametrize("wire", [
    b"not-json\n", b"[]\n", b'{"type":"stdin","data":"!"}\n',
    b'{"type":"stdin","data":null}\n', b'{"type":"unknown"}\n',
    b"x" * (bridge.MAX_FRAME_BYTES + 1),
])
def test_malformed_or_oversized_input_cancels_child(wire):
    with running_bridge(python_command("import time; time.sleep(60)")) as proc:
        proc.stdin.write(wire)
        frame = json.loads(read_line(proc))
        assert frame["type"] == "error"
        assert proc.wait(timeout=3) == 125


@pytest.mark.parametrize("method", ["frame", "disconnect", "signal"])
def test_cancellation_terminates_remote_process(method):
    command = python_command("import os,time; print(os.getpid(),flush=True); time.sleep(60)")
    with running_bridge(command) as proc:
        pid_line = bytearray()
        while not pid_line.endswith(b"\n"):
            frame = json.loads(read_line(proc))
            assert frame["type"] == "stdout"
            pid_line.extend(base64.b64decode(frame["data"], validate=True))
        child_pid = int(pid_line)
        if method == "frame":
            send(proc, {"type": "cancel"})
            assert json.loads(read_line(proc))["type"] == "error"
        elif method == "disconnect":
            proc.stdin.close()
            assert json.loads(read_line(proc))["type"] == "error"
        else:
            proc.send_signal(signal.SIGTERM)
        assert proc.wait(timeout=3) != 0
        # The bridge must terminate its child, not leave a detached command.
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            try:
                os.kill(child_pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.02)
        else:
            pytest.fail("remote command was left behind after cancellation")


def test_input_writer_can_be_cancelled_when_child_does_not_read():
    with running_bridge(python_command("import time; time.sleep(60)")) as proc:
        send(proc, {"type": "stdin", "data": base64.b64encode(b"x" * 32000).decode()})
        proc.send_signal(signal.SIGTERM)
        assert proc.wait(timeout=3) == 128 + signal.SIGTERM
