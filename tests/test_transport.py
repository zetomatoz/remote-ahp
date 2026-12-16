import base64
import io
import json
import os
import threading
from collections import deque
from types import SimpleNamespace

import pytest
from websockets.exceptions import ConnectionClosedError

from aca_tunnel import core, transport
from aca_tunnel.providers import aca


def inner(kind, data=None, code=None):
    frame = {"type": kind}
    if data is not None:
        frame["data"] = base64.b64encode(data).decode()
    if code is not None:
        frame["exitCode"] = code
    return (json.dumps(frame) + "\n").encode()


def outer(data, kind="stdout"):
    return json.dumps({"type": kind, "data": base64.b64encode(data).decode()})


class FakeWebSocket:
    def __init__(self, frames):
        self.frames = deque(frames)
        self.sent = []
        self.eof = threading.Event()
        self.closed = threading.Event()
        self.timeouts = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def send(self, raw):
        frame = json.loads(raw)
        self.sent.append(frame)
        if frame["type"] == "stdin":
            message = json.loads(base64.b64decode(frame["data"]))
            if message["type"] == "closeStdin":
                self.eof.set()

    def recv(self, timeout=None):
        self.timeouts.append(timeout)
        frame = self.frames.popleft()
        return frame() if callable(frame) else frame

    def close(self):
        self.closed.set()


@pytest.fixture
def config():
    return SimpleNamespace(subscription_id="subscription", resource_group="group",
                           sandbox_group="sandboxes", location="eastus2",
                           api_version="2026-02-01-preview")


@pytest.fixture
def credential():
    calls = []

    def get_token(scope):
        calls.append(scope)
        return SimpleNamespace(token="private-test-token")

    return SimpleNamespace(get_token=get_token, calls=calls)


def install_ws(monkeypatch, ws):
    captured = {}

    def connect(url, **kwargs):
        captured.update(url=url, **kwargs)
        return ws

    _, truststore, closed_error = aca._dependencies()
    monkeypatch.setattr(aca, "_dependencies", lambda: (connect, truststore, closed_error))
    return captured


def run(config, credential, **kwargs):
    return transport.run_command(config, "sandbox", credential, "cat",
                                 stdout=kwargs.pop("stdout", io.BytesIO()),
                                 stderr=kwargs.pop("stderr", io.BytesIO()),
                                 stdin=kwargs.pop("stdin", io.BytesIO()), **kwargs)


def test_aca_provider_works_directly_with_generic_pump(monkeypatch, config, credential):
    ws = FakeWebSocket([outer(aca.READY + inner("stdout", b"direct\x00\xff")
                              + inner("exit_code", code=17))])
    install_ws(monkeypatch, ws)
    stdout = io.BytesIO()
    provider = aca.AcaExec(config, "sandbox", credential)
    assert core.run_exec(provider, "printf direct", io.BytesIO(), stdout, io.BytesIO()) == 17
    assert stdout.getvalue() == b"direct\x00\xff"
    assert ws.closed.is_set()


def test_aca_session_chunks_large_input_without_exposing_bridge_limits(monkeypatch, config, credential):
    payload = bytes(range(256)) * 512
    ws = FakeWebSocket([])
    install_ws(monkeypatch, ws)
    with aca.AcaExec(config, "sandbox", credential).open("cat") as session:
        session.send(payload)
        session.close_stdin()
    frames = [json.loads(base64.b64decode(frame["data"]))
              for frame in ws.sent if frame["type"] == "stdin"]
    assert b"".join(base64.b64decode(frame["data"])
                    for frame in frames if frame["type"] == "stdin") == payload
    assert all(len(json.dumps(frame)) < aca.MAX_FRAME_BYTES for frame in frames)
    assert frames[-1] == {"type": "closeStdin"}


def test_start_failure_closes_carrier_before_session_is_yielded(monkeypatch, config, credential):
    ws = FakeWebSocket([])

    def failed_send(_frame):
        raise OSError("unable to start")

    ws.send = failed_send
    install_ws(monkeypatch, ws)
    with pytest.raises(OSError, match="unable to start"):
        run(config, credential)
    assert ws.closed.is_set()
    assert not any(t.name == "aca-tunnel-stdin" for t in threading.enumerate())


def test_binary_input_output_eof_and_separate_stderr(monkeypatch, config, credential):
    payload = bytes(range(256)) * 80
    wire = aca.READY + inner("stdout", payload) + inner("stderr", b"child diagnostic\x00")
    frames = [outer(wire[i:i + 113]) for i in range(0, len(wire), 113)]
    frames.insert(0, outer(b"service diagnostic\n", "stderr"))
    ws = FakeWebSocket(frames)

    def exit_after_input():
        assert ws.eof.wait(2), "sender did not forward stdin EOF"
        return outer(inner("exit_code", code=23))

    ws.frames.append(exit_after_input)
    captured = install_ws(monkeypatch, ws)
    stdout, stderr = io.BytesIO(), io.BytesIO()
    assert run(config, credential, stdin=io.BytesIO(payload), stdout=stdout, stderr=stderr) == 23
    assert stdout.getvalue() == payload
    assert stderr.getvalue() == b"service diagnostic\nchild diagnostic\x00"
    messages = [json.loads(base64.b64decode(frame["data"]))
                for frame in ws.sent if frame["type"] == "stdin"]
    assert b"".join(base64.b64decode(frame["data"])
                    for frame in messages if frame["type"] == "stdin") == payload
    assert messages[-1] == {"type": "closeStdin"}
    assert credential.calls == [aca.TOKEN_SCOPE]
    assert captured["additional_headers"] == {"Authorization": "Bearer private-test-token"}
    assert "private-test-token" not in json.dumps(ws.sent)
    assert captured["ssl"].verify_mode == aca.ssl.CERT_REQUIRED
    assert ws.closed.is_set()


def test_endpoint_quotes_every_resource_segment(config):
    config.resource_group = "a/b c"
    url = aca.websocket_url(config, "sandbox/id")
    assert "resourceGroups/a%2Fb%20c/" in url
    assert "/sandboxes/sandbox%2Fid/exec/stream?api-version=2026-02-01-preview" in url


def test_no_devsy_caller_needs_no_api_version_or_workspace(monkeypatch, credential):
    from aca_exec.transport import READY, bridge_command, run_command, websocket_url

    # The upstream launcher passes SimpleNamespace(**state), with no api_version.
    cfg = SimpleNamespace(subscription_id="sub", resource_group="rg", sandbox_group="sg",
                          location="eastus2")
    expected = ("wss://management.eastus2.azuredevcompute.io/subscriptions/sub/resourceGroups/rg/"
                "sandboxGroups/sg/sandboxes/id/exec/stream?api-version=2026-02-01-preview")
    assert websocket_url(cfg, "id") == expected
    assert READY == b"DEVSY_ACA_BRIDGE_READY_V1\n"
    ws = FakeWebSocket([outer(READY)])
    captured = install_ws(monkeypatch, ws)

    def reply():
        assert ws.eof.wait(2)
        return outer(inner("stdout", b"\x00\xff") + inner("stderr", b"diagnostic")
                     + inner("exit_code", code=37))

    ws.frames.append(reply)
    command = "docker exec -i --user root some-container /usr/sbin/sshd -i -e -f /etc/ssh/aca-remote/sshd_config"
    output, errors = io.BytesIO(), io.BytesIO()
    assert run_command(cfg, "id", credential, command, io.BytesIO(b"\x00\xff"), output, errors) == 37
    assert output.getvalue() == b"\x00\xff"
    assert errors.getvalue() == b"diagnostic"
    assert captured["url"] == expected
    assert ws.sent[0] == {"type": "start", "start": {
        "command": "/bin/sh", "args": ["-c", bridge_command(command)],
        "tty": True, "stdin": True, "height": 24, "width": 80,
    }}


def test_prototype_target_honors_explicit_api_version():
    from aca_tunnel import Target

    target = Target("00000000-0000-0000-0000-000000000001", "rg", "sg", "eastus2",
                    api_version="2026-01-01")
    assert aca.websocket_url(target, "id").endswith("/exec/stream?api-version=2026-01-01")


def test_duck_typed_config_cannot_redirect_bearer_token_destination(config):
    config.location = "attacker.invalid/"
    with pytest.raises(ValueError, match="region"):
        aca.websocket_url(config, "sandbox")


@pytest.mark.parametrize("tail", [
    b"not-json\n", b"[]\n", b'{"type":"stdout","data":"!"}\n',
    b'{"type":"stdout","data":123}\n', b'{"type":"surprise"}\n',
    b'{"type":"exit_code","exitCode":true}\n',
    b'{"type":"exit_code","exitCode":"0"}\n',
    b'{"type":"exit_code","exitCode":-1}\n',
    b'{"type":"exit_code","exitCode":256}\n',
    b'{"type":"stdout","data":"","extra":1}\n',
    inner("exit_code", code=0) + b"unexpected trailing data",
])
def test_rejects_malformed_inner_protocol(monkeypatch, config, credential, tail):
    ws = FakeWebSocket([outer(aca.READY + tail)])
    install_ws(monkeypatch, ws)
    with pytest.raises(aca.ProtocolError):
        run(config, credential)
    assert ws.closed.is_set()
    assert not any(t.name == "aca-tunnel-stdin" for t in threading.enumerate())


@pytest.mark.parametrize("raw", ['[]', '{broken', '{"type":"stdout","data":"!"}'])
def test_rejects_malformed_outer_protocol(monkeypatch, config, credential, raw):
    ws = FakeWebSocket([raw])
    install_ws(monkeypatch, ws)
    with pytest.raises(aca.ProtocolError):
        run(config, credential)


def test_limit_applies_across_websocket_messages(monkeypatch, config, credential):
    ws = FakeWebSocket([outer(aca.READY), outer(b"x" * aca.MAX_FRAME_BYTES), outer(b"x")])
    install_ws(monkeypatch, ws)
    with pytest.raises(aca.ProtocolError, match="size limit"):
        run(config, credential)


def test_outer_exit_is_not_success_without_child_status(monkeypatch, config, credential):
    ws = FakeWebSocket([outer(aca.READY), json.dumps({"type": "exit_code", "exitCode": 0})])
    install_ws(monkeypatch, ws)
    with pytest.raises(aca.ProtocolError, match="without command exit status"):
        run(config, credential)


def test_total_startup_deadline_is_not_reset_by_service_output(monkeypatch, config, credential):
    clock = [0.0]
    monkeypatch.setattr(aca.time, "monotonic", lambda: clock[0])

    def noise():
        clock[0] += 0.03
        return outer(b"starting\n", "stderr")

    ws = FakeWebSocket([noise, noise, noise])
    install_ws(monkeypatch, ws)
    with pytest.raises(TimeoutError, match="readiness"):
        run(config, credential, startup_timeout=0.05)
    assert ws.timeouts == pytest.approx([0.05, 0.02])


def test_control_notifications_do_not_reset_adapter_receive_deadline(monkeypatch, config, credential):
    clock = [0.0]
    monkeypatch.setattr(aca.time, "monotonic", lambda: clock[0])

    def notification():
        clock[0] += 0.03
        return json.dumps({"type": "notification"})

    ws = FakeWebSocket([notification, notification, notification])
    install_ws(monkeypatch, ws)
    with pytest.raises(TimeoutError, match="readiness"):
        run(config, credential, startup_timeout=0.05)
    assert ws.timeouts == pytest.approx([0.05, 0.02])


@pytest.mark.parametrize("fail", [False, True])
def test_empty_fd_stdin_is_cancellable_and_not_consumed_after_return(monkeypatch, config, credential, fail):
    read_fd, write_fd = os.pipe()
    try:
        with os.fdopen(read_fd, "rb", buffering=0) as stream:
            tail = b"invalid\n" if fail else inner("exit_code", code=0)
            ws = FakeWebSocket([outer(aca.READY), outer(tail)])
            install_ws(monkeypatch, ws)
            if fail:
                with pytest.raises(aca.ProtocolError):
                    run(config, credential, stdin=stream)
            else:
                assert run(config, credential, stdin=stream) == 0
            assert not stream.closed
            assert not any(t.name == "aca-tunnel-stdin" for t in threading.enumerate())
            os.write(write_fd, b"next invocation")
            assert os.read(stream.fileno(), 15) == b"next invocation"
    finally:
        os.close(write_fd)


def test_input_read_failure_wakes_receive_and_is_reported(monkeypatch, config, credential):
    class BadReader(io.BytesIO):
        def read(self, _size=-1):
            raise OSError("input failed")

    ws = FakeWebSocket([outer(aca.READY)])

    def wait_for_close():
        assert ws.closed.wait(2)
        raise ConnectionClosedError(None, None)

    ws.frames.append(wait_for_close)
    install_ws(monkeypatch, ws)
    with pytest.raises(RuntimeError, match="Unable to forward stdin"):
        run(config, credential, stdin=BadReader())


def test_blocked_network_sender_is_unblocked_before_return(monkeypatch, config, credential):
    started = threading.Event()
    interrupted = threading.Event()
    ws = FakeWebSocket([outer(aca.READY)])
    original_send = ws.send

    def send(raw):
        if json.loads(raw)["type"] == "stdin":
            started.set()
            assert interrupted.wait(3), "socket wasn't interrupted"
            raise OSError("socket closed")
        original_send(raw)

    def exit_after_send_starts():
        assert started.wait(2)
        return outer(inner("exit_code", code=0))

    ws.send = send
    ws.socket = SimpleNamespace(shutdown=lambda _how: interrupted.set())
    ws.frames.append(exit_after_send_starts)
    install_ws(monkeypatch, ws)
    assert run(config, credential, stdin=io.BytesIO(b"input")) == 0
    assert interrupted.is_set()
    assert not any(t.name == "aca-tunnel-stdin" for t in threading.enumerate())


def test_rejects_non_cancellable_input(config, credential):
    with pytest.raises(ValueError, match="stdin must"):
        run(config, credential, stdin=SimpleNamespace(read=lambda size: b""))
    assert credential.calls == []
