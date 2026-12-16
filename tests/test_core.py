"""Exercise the provider contract using native bytes, without ACA or a codec."""
import io
import os
import queue
import threading
from collections import deque
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from aca_tunnel import core


class NativeSession:
    """An in-memory exec peer that echoes bytes and exits after stdin EOF."""

    def __init__(self):
        self.events = queue.Queue()
        self.events.put(core.ExecEvent("ready"))
        self.received = bytearray()
        self.stdin_closed = False
        self.aborted = threading.Event()

    def send(self, data):
        assert isinstance(data, bytes)
        assert not self.stdin_closed
        self.received.extend(data)
        # Provider event boundaries need not match send boundaries.
        self.events.put(core.ExecEvent("stdout", data[:17]))
        self.events.put(core.ExecEvent("stdout", data[17:]))

    def close_stdin(self):
        assert not self.stdin_closed
        self.stdin_closed = True
        self.events.put(core.ExecEvent("stderr", b"native diagnostic\x00\xff"))
        self.events.put(core.ExecEvent("exit", exit_code=37))

    def receive(self, timeout=None):
        try:
            event = self.events.get(timeout=2 if timeout is None else timeout)
        except queue.Empty as exc:
            raise TimeoutError("native peer did not produce an event") from exc
        if event is None:
            raise EOFError("native channel closed")
        return event

    def abort(self):
        self.aborted.set()
        self.events.put(None)


class ScriptedSession(NativeSession):
    def __init__(self, events):
        super().__init__()
        self.script = deque(events)
        self.timeouts = []

    def receive(self, timeout=None):
        self.timeouts.append(timeout)
        if not self.script:
            raise EOFError("native channel ended")
        event = self.script.popleft()
        return event() if callable(event) else event


class NativeProvider:
    def __init__(self, session):
        self.session = session
        self.commands = []
        self.closed = False

    @contextmanager
    def open(self, command):
        self.commands.append(command)
        try:
            yield self.session
        finally:
            self.session.abort()
            self.closed = True


def run(provider, *, stdin=None, stdout=None, stderr=None, **kwargs):
    return core.run_exec(provider, "native echo",
                         stdin=io.BytesIO() if stdin is None else stdin,
                         stdout=io.BytesIO() if stdout is None else stdout,
                         stderr=io.BytesIO() if stderr is None else stderr,
                         **kwargs)


def test_native_bytes_round_trip_eof_stderr_and_exit_without_bridge():
    payload = bytes(range(256)) * 512
    session = NativeSession()
    provider = NativeProvider(session)
    stdin, stdout, stderr = io.BytesIO(payload), io.BytesIO(), io.BytesIO()

    assert run(provider, stdin=stdin, stdout=stdout, stderr=stderr) == 37
    assert bytes(session.received) == payload
    assert stdout.getvalue() == payload
    assert stderr.getvalue() == b"native diagnostic\x00\xff"
    assert session.stdin_closed
    assert provider.commands == ["native echo"]
    assert provider.closed
    assert not stdin.closed and not stdout.closed and not stderr.closed


def test_partial_binary_output_writes_are_completed_for_both_streams():
    class ShortWriter:
        def __init__(self):
            self.data = bytearray()
            self.flushes = 0

        def write(self, data):
            assert isinstance(data, bytes)
            count = min(7, len(data))
            self.data.extend(data[:count])
            return count

        def flush(self):
            self.flushes += 1

    payload = bytes(range(256)) * 19
    diagnostics = b"diagnostic\x00\xff" * 31
    provider = NativeProvider(ScriptedSession([
        core.ExecEvent("ready"), core.ExecEvent("stdout", payload),
        core.ExecEvent("stderr", diagnostics), core.ExecEvent("exit", exit_code=23),
    ]))
    stdout, stderr = ShortWriter(), ShortWriter()
    assert run(provider, stdout=stdout, stderr=stderr) == 23
    assert bytes(stdout.data) == payload
    assert bytes(stderr.data) == diagnostics
    assert stdout.flushes and stderr.flushes
    assert provider.closed


@pytest.mark.parametrize("kind", ["stdout", "stderr"])
@pytest.mark.parametrize("count", [0, None])
def test_binary_output_without_write_progress_fails_and_releases_session(kind, count):
    writer = SimpleNamespace(write=lambda _data: count, flush=lambda: None)
    provider = NativeProvider(ScriptedSession([
        core.ExecEvent("ready"), core.ExecEvent(kind, b"undelivered bytes"),
        core.ExecEvent("exit", exit_code=0),
    ]))
    with pytest.raises(OSError, match="progress"):
        run(provider, **{kind: writer})
    assert provider.closed


def test_stdin_is_not_read_until_provider_reports_readiness():
    read_started = threading.Event()

    class ObservedInput(io.BytesIO):
        def read(self, size=-1):
            read_started.set()
            return super().read(size)

    session = NativeSession()
    initial_receive = session.receive
    startup_events = deque(["stderr", "ready"])

    def receive(timeout=None):
        if startup_events:
            assert not read_started.is_set()
            kind = startup_events.popleft()
            if kind == "ready":
                return initial_receive(timeout)
            return core.ExecEvent("stderr", b"starting native exec\n")
        return initial_receive(timeout)

    session.receive = receive
    output = io.BytesIO()
    assert run(NativeProvider(session), stdin=ObservedInput(b"hello"), stdout=output) == 37
    assert read_started.is_set()
    assert output.getvalue() == b"hello"


def test_startup_deadline_is_total_despite_provider_diagnostics(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(core.time, "monotonic", lambda: clock[0])

    def diagnostic():
        clock[0] += 0.03
        return core.ExecEvent("stderr", b"still starting\n")

    session = ScriptedSession([diagnostic, diagnostic, diagnostic])
    provider = NativeProvider(session)
    with pytest.raises(TimeoutError, match="readiness"):
        run(provider, startup_timeout=0.05)
    assert session.timeouts == pytest.approx([0.05, 0.02])
    assert provider.closed


@pytest.mark.parametrize("failure", [False, True])
def test_fd_input_is_released_after_success_or_protocol_failure(failure):
    read_fd, write_fd = os.pipe()
    before = set(threading.enumerate())
    try:
        with os.fdopen(read_fd, "rb", buffering=0) as stream:
            final = core.ExecEvent("unknown") if failure else core.ExecEvent("exit", exit_code=0)
            provider = NativeProvider(ScriptedSession([core.ExecEvent("ready"), final]))
            if failure:
                with pytest.raises(core.ProtocolError):
                    run(provider, stdin=stream)
            else:
                assert run(provider, stdin=stream) == 0
            assert provider.closed
            assert not stream.closed
            assert not (set(threading.enumerate()) - before)
            os.write(write_fd, b"next invocation")
            assert os.read(stream.fileno(), 15) == b"next invocation"
    finally:
        os.close(write_fd)


def test_blocked_provider_send_is_aborted_before_return():
    entered_send = threading.Event()
    session = ScriptedSession([core.ExecEvent("ready")])

    def blocked_send(_data):
        entered_send.set()
        assert session.aborted.wait(3), "core did not cancel a blocked provider send"
        raise OSError("session aborted")

    def exit_while_send_blocked():
        assert entered_send.wait(2), "input sender did not run"
        return core.ExecEvent("exit", exit_code=0)

    session.send = blocked_send
    session.script.append(exit_while_send_blocked)
    before = set(threading.enumerate())
    provider = NativeProvider(session)
    assert run(provider, stdin=io.BytesIO(b"input")) == 0
    assert session.aborted.is_set()
    assert provider.closed
    assert not (set(threading.enumerate()) - before)


@pytest.mark.parametrize("input_failure", [False, True])
def test_sender_failure_interrupts_receive_and_preserves_cause(input_failure):
    failure = OSError("native input failure")

    class BadInput(io.BytesIO):
        def read(self, _size=-1):
            raise failure

    session = NativeSession()

    def fail_send(_data):
        raise failure

    if input_failure:
        stdin = BadInput()
    else:
        stdin = io.BytesIO(b"input")
        session.send = fail_send
    provider = NativeProvider(session)
    with pytest.raises(RuntimeError, match="Unable to forward stdin") as error:
        run(provider, stdin=stdin)
    assert error.value.__cause__ is failure
    assert session.aborted.is_set()
    assert provider.closed


@pytest.mark.parametrize("events", [[], [core.ExecEvent("ready")]])
def test_channel_eof_without_exit_status_is_failure(events):
    provider = NativeProvider(ScriptedSession(events))
    with pytest.raises(core.ProtocolError):
        run(provider)
    assert provider.closed


def test_provider_context_cannot_turn_missing_exit_into_success():
    class SuppressingProvider(NativeProvider):
        @contextmanager
        def open(self, command):
            try:
                yield self.session
            except Exception:
                pass
            finally:
                self.session.abort()
                self.closed = True

    provider = SuppressingProvider(ScriptedSession([]))
    with pytest.raises(core.ProtocolError, match="without command exit status"):
        run(provider)
    assert provider.closed


@pytest.mark.parametrize("events", [
    [core.ExecEvent("stdout", b"before readiness")],
    [core.ExecEvent("exit", exit_code=0)],
    [core.ExecEvent("ready"), core.ExecEvent("ready")],
    [core.ExecEvent("ready"), core.ExecEvent("unknown")],
    [core.ExecEvent("ready"), core.ExecEvent("stdout", "text instead of bytes")],
    [core.ExecEvent("ready"), core.ExecEvent("exit", exit_code=True)],
    [core.ExecEvent("ready"), core.ExecEvent("exit", exit_code=-1)],
    [core.ExecEvent("ready"), core.ExecEvent("exit", exit_code=256)],
    [core.ExecEvent("ready"), core.ExecEvent("exit")],
])
def test_invalid_provider_events_fail_and_release_session(events):
    provider = NativeProvider(ScriptedSession(events))
    with pytest.raises(core.ProtocolError):
        run(provider)
    assert provider.closed


def test_uncancellable_input_is_rejected_before_provider_open():
    provider = NativeProvider(NativeSession())
    with pytest.raises(ValueError, match="stdin must"):
        run(provider, stdin=SimpleNamespace(read=lambda _size: b""))
    assert provider.commands == []


@pytest.mark.parametrize("timeout", [0, -1, float("inf"), float("nan"), "45"])
def test_invalid_startup_timeout_is_rejected_before_provider_open(timeout):
    provider = NativeProvider(NativeSession())
    with pytest.raises(ValueError, match="startup_timeout"):
        run(provider, startup_timeout=timeout)
    assert provider.commands == []
