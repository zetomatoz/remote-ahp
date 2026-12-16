"""Self-contained remote pipe bridge carried by an ACA raw PTY.

Derived from devsy-provider-aca-sandboxes (MIT). This file is uploaded as
Python source; keep it standard-library-only and independent of this package.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import select
import signal
import subprocess
import sys
import threading

# Preserve the no-devsy transport's handshake, including its historical name.
READY_MARKER = "DEVSY_ACA_BRIDGE_READY_V1"
MAX_FRAME_BYTES = 64 * 1024
POLL_INTERVAL = 0.05


def _input_frame(line):
    """Validate the private protocol, without echoing untrusted input."""
    try:
        frame = json.loads(line)
        if not isinstance(frame, dict):
            raise ValueError
        kind = frame.get("type")
        if kind == "stdin" and set(frame) == {"type", "data"}:
            if not isinstance(frame["data"], str):
                raise ValueError
            return kind, base64.b64decode(frame["data"], validate=True)
        if kind in ("closeStdin", "cancel") and set(frame) == {"type"}:
            return kind, None
    except (ValueError, TypeError, UnicodeError, binascii.Error):
        pass
    raise ValueError("Invalid bridge input frame")


def main():
    if len(sys.argv) != 2:
        raise SystemExit("aca-tunnel bridge requires one command")
    child = subprocess.Popen(
        ["/bin/sh", "-c", sys.argv[1]], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
        start_new_session=True,
    )
    output_lock = threading.Lock()
    stop_input = threading.Event()
    failures = []

    def kill_child():
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    def cancel(signum, _frame):
        kill_child()
        # Reap directly: the interrupted main thread may hold Popen's wait lock.
        try:
            os.waitpid(child.pid, 0)
        except ChildProcessError:
            pass
        os._exit(128 + signum)

    for signum in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, cancel)

    def fail(message):
        failures.append(message)
        kill_child()

    def emit(kind, data=None, code=None, message=None):
        frame = {"type": kind}
        if data is not None:
            frame["data"] = base64.b64encode(data).decode("ascii")
        if code is not None:
            frame["exitCode"] = code
        if message is not None:
            frame["message"] = message
        wire = (json.dumps(frame, separators=(",", ":")) + "\n").encode("ascii")
        try:
            with output_lock:
                sys.stdout.buffer.write(wire)
                sys.stdout.buffer.flush()
        except (BrokenPipeError, OSError):
            # No peer remains to receive output; don't strand its command.
            kill_child()
            os._exit(125)

    def drain(stream, kind):
        try:
            while True:
                data = os.read(stream.fileno(), 16384)
                if not data:
                    return
                emit(kind, data=data)
        except OSError:
            fail("Unable to read command output")
        finally:
            stream.close()

    def feed():
        pending = bytearray()
        closed = False
        input_fd = sys.stdin.fileno()
        # A hung-up terminal can stop reporting itself as a tty.
        input_is_tty = os.isatty(input_fd)
        child_fd = child.stdin.fileno()
        os.set_blocking(child_fd, False)
        try:
            while not stop_input.is_set():
                readable, _, _ = select.select([input_fd], [], [], POLL_INTERVAL)
                if not readable:
                    continue
                data = os.read(input_fd, 4096)
                if not data:
                    # A pipe writer may close after a complete closeStdin.
                    # Losing a raw PTY means the entire session has gone away.
                    if (input_is_tty or not closed or pending) and child.poll() is None:
                        fail("Bridge input channel disconnected")
                    return
                pending.extend(data)
                while b"\n" in pending:
                    line, _, rest = pending.partition(b"\n")
                    pending[:] = rest
                    if len(line) > MAX_FRAME_BYTES:
                        raise ValueError("Bridge input frame exceeds size limit")
                    kind, payload = _input_frame(line)
                    if kind == "cancel":
                        fail("Remote command cancelled")
                        return
                    if kind == "closeStdin":
                        if closed:
                            raise ValueError("Duplicate bridge stdin close")
                        child.stdin.close()
                        closed = True
                        continue
                    if closed:
                        raise ValueError("Bridge stdin data after close")
                    view = memoryview(payload)
                    while view and not stop_input.is_set():
                        _, writable, _ = select.select([], [child_fd], [], POLL_INTERVAL)
                        if writable:
                            try:
                                view = view[os.write(child_fd, view):]
                            except BlockingIOError:
                                continue
                if len(pending) > MAX_FRAME_BYTES:
                    raise ValueError("Bridge input frame exceeds size limit")
        except BrokenPipeError:
            # A command may intentionally stop reading before it exits.
            pass
        except (ValueError, OSError):
            if not stop_input.is_set():
                fail("Invalid or oversized bridge input")
        finally:
            child.stdin.close()

    # Wait until terminal raw mode is active before allowing client input.
    try:
        sys.stdout.buffer.write((READY_MARKER + "\n").encode("ascii"))
        sys.stdout.buffer.flush()
    except (BrokenPipeError, OSError):
        kill_child()
        child.wait()
        return 125
    readers = [threading.Thread(target=drain, args=(child.stdout, "stdout")),
               threading.Thread(target=drain, args=(child.stderr, "stderr"))]
    input_thread = threading.Thread(target=feed)
    for thread in readers:
        thread.start()
    input_thread.start()
    code = child.wait()
    stop_input.set()
    input_thread.join()
    for thread in readers:
        thread.join()
    if failures:
        emit("error", message=failures[0])
        return 125
    emit("exit_code", code=code if code >= 0 else 128 - code)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
