"""Provider-independent binary command streams, using only the standard library.

Providers decide how commands start and bytes travel. Native binary providers
need neither the ACA bridge protocol nor a terminal. This pump never interprets
SSH traffic.
"""
from __future__ import annotations

from dataclasses import dataclass
import io
import math
import os
import select
import sys
import threading
import time
from typing import BinaryIO, ContextManager, Literal, Protocol

POLL_INTERVAL = 0.05


class ProtocolError(RuntimeError):
    """A provider or its remote endpoint violated the stream contract."""


@dataclass(frozen=True)
class ExecEvent:
    """One decoded event; output is bytes and exit status is 0..255.

    Emit exactly one ready before stdout or exit. Diagnostic stderr may precede
    readiness. Exit follows all output and is final. Only stdout/stderr use data;
    only exit uses exit_code.
    """

    kind: Literal["ready", "stdout", "stderr", "exit"]
    data: bytes = b""
    exit_code: int | None = None


class ExecSession(Protocol):
    """A decoded full-duplex command session owned by a provider context.

    One sender calls send/close_stdin concurrently with one receiver. Input EOF
    half-closes the session: output stays readable. Operations apply backpressure
    instead of buffering unlimited data. Abort must be thread-safe, idempotent,
    non-raising, and promptly unblock pending send/receive. The provider context
    releases resources and cancels an unfinished command on exit.
    """

    def send(self, data: bytes) -> None:
        """Forward all bytes, blocking for backpressure if necessary."""
        ...

    def close_stdin(self) -> None:
        """Send input EOF without closing the output channel."""
        ...

    def receive(self, timeout: float | None = None) -> ExecEvent:
        """Return an event; raise TimeoutError on timeout or EOFError on close."""
        ...

    def abort(self) -> None:
        """Interrupt both directions without waiting on their IO locks."""
        ...


class ExecProvider(Protocol):
    """Start a command, yielding a session and releasing it on context exit.

    The provider defines command syntax and owns connection/startup timeouts
    before yielding. Readiness need not be reached on context entry.
    Authentication and target lifecycle remain the provider/caller's concern.
    """

    def open(self, command: str) -> ContextManager[ExecSession]:
        ...


def _validate_event(event: ExecEvent) -> None:
    if not isinstance(event, ExecEvent) or not isinstance(event.data, bytes):
        raise ProtocolError("Invalid exec event")
    if event.kind in ("stdout", "stderr") and event.exit_code is None:
        return
    if event.kind == "ready" and event.data == b"" and event.exit_code is None:
        return
    if (event.kind == "exit" and event.data == b"" and type(event.exit_code) is int
            and 0 <= event.exit_code <= 255):
        return
    raise ProtocolError("Invalid exec event")


def _write_all(stream, data: bytes) -> None:
    offset = 0
    while offset < len(data):
        end = min(offset + 64 * 1024, len(data))
        count = stream.write(data[offset:end])
        if type(count) is not int or not 0 < count <= end - offset:
            raise OSError("Binary output write did not report valid progress")
        offset += count
    stream.flush()


def run_exec(provider: ExecProvider, command: str, stdin: BinaryIO | None = None,
             stdout: BinaryIO | None = None, stderr: BinaryIO | None = None,
             *, startup_timeout: float = 45) -> int:
    """Pump binary command streams and return the remote exit status.

    Input must be BytesIO or an exclusively owned POSIX file descriptor so a
    pending read can be cancelled. Outputs need write(bytes), returning a byte
    count, and flush(); partial writes are completed. Caller streams stay open.
    Defaults are the process's binary standard streams.

    The readiness deadline begins after provider.open enters and does not reset
    on diagnostics. This is not a command execution timeout. No forwarding
    thread remains on return; providers must honor ExecSession.abort even when
    a network send is blocked. Failed commands are never retried automatically.
    """
    if os.name != "posix":
        raise RuntimeError("aca-connect transport currently supports macOS and Linux")
    if (isinstance(startup_timeout, bool) or not isinstance(startup_timeout, (int, float))
            or not math.isfinite(startup_timeout) or startup_timeout <= 0):
        raise ValueError("startup_timeout must be a positive finite number")
    stdin = sys.stdin.buffer if stdin is None else stdin
    stdout = sys.stdout.buffer if stdout is None else stdout
    stderr = sys.stderr.buffer if stderr is None else stderr
    input_fd = None
    if not isinstance(stdin, io.BytesIO):
        try:
            input_fd = stdin.fileno()
            os.fstat(input_fd)
        except (AttributeError, OSError, ValueError, TypeError) as exc:
            raise ValueError("stdin must be a POSIX file stream or BytesIO") from exc

    ready, stop = threading.Event(), threading.Event()
    sender_errors = []
    exit_code = None
    with provider.open(command) as session:
        deadline = time.monotonic() + startup_timeout

        def send_input():
            ready.wait()
            try:
                while not stop.is_set():
                    if input_fd is not None:
                        readable, _, _ = select.select([input_fd], [], [], POLL_INTERVAL)
                        if not readable or stop.is_set():
                            continue
                        data = os.read(input_fd, 4096)
                    else:
                        data = stdin.read(4096)
                    if stop.is_set():
                        return
                    if data:
                        session.send(data)
                    else:
                        session.close_stdin()
                        return
            except Exception as exc:
                if not stop.is_set():
                    sender_errors.append(exc)
                    session.abort()

        sender = threading.Thread(target=send_input, name="aca-connect-stdin")
        sender.start()
        try:
            while exit_code is None:
                timeout = None if ready.is_set() else deadline - time.monotonic()
                if timeout is not None and timeout <= 0:
                    raise TimeoutError("Timed out waiting for exec readiness")
                try:
                    event = session.receive(timeout=timeout)
                except TimeoutError as exc:
                    if not ready.is_set():
                        raise TimeoutError("Timed out waiting for exec readiness") from exc
                    raise
                except EOFError as exc:
                    raise ProtocolError("Exec session closed without command exit status") from exc
                _validate_event(event)
                if event.kind == "ready":
                    if ready.is_set():
                        raise ProtocolError("Duplicate exec readiness")
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Timed out waiting for exec readiness")
                    ready.set()
                elif event.kind == "stderr":
                    _write_all(stderr, event.data)
                elif not ready.is_set():
                    raise ProtocolError("Exec output before readiness")
                elif event.kind == "stdout":
                    _write_all(stdout, event.data)
                else:
                    exit_code = event.exit_code
        except Exception:
            if sender_errors:
                raise RuntimeError("Unable to forward stdin to exec session") from sender_errors[0]
            raise
        finally:
            stop.set()
            ready.set()
            sender.join(timeout=2 * POLL_INTERVAL + 0.1)
            if sender.is_alive():
                session.abort()
                sender.join()
    if sender_errors:
        raise RuntimeError("Unable to forward stdin to exec session") from sender_errors[0]
    if exit_code is None:
        # A provider context must not turn a swallowed receive failure into
        # success (or a None result that violates the public status contract).
        raise ProtocolError("Exec session ended without command exit status")
    return exit_code
