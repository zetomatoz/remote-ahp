"""ACA Sandboxes exec adapter for the provider-independent stream pump.

The API envelope, authentication audience, raw PTY and framed Python bridge are
ACA concerns. Optional dependencies load only when a session is opened.
Derived from devsy-provider-aca-sandboxes (MIT).
"""
from __future__ import annotations

import base64
import binascii
from collections import deque
from contextlib import contextmanager
import json
import math
import re
import shlex
import socket
import ssl
import time
from importlib.resources import files
from typing import Iterator
from urllib.parse import quote

from ..bridge import MAX_FRAME_BYTES, READY_MARKER
from ..config import API_VERSION
from ..core import ExecEvent, ExecSession, ProtocolError

READY = (READY_MARKER + "\n").encode("ascii")
TOKEN_SCOPE = "https://dynamicsessions.io/.default"
MAX_WEBSOCKET_BYTES = 8 * 1024 * 1024


def _dependencies():
    try:
        import truststore
        from websockets.exceptions import ConnectionClosed
        from websockets.sync.client import connect
    except ImportError as exc:
        raise RuntimeError("ACA exec requires optional dependencies; install 'aca-tunnel[aca]'") from exc
    return connect, truststore, ConnectionClosed


def websocket_url(config, sandbox_id: str) -> str:
    # Duck-typed configs must not be able to redirect the bearer token.
    if not isinstance(config.location, str) or not re.fullmatch(r"[a-z][a-z0-9]{1,31}", config.location):
        raise ValueError("Location must be an Azure public-cloud region name")
    parts = ["subscriptions", config.subscription_id, "resourceGroups",
             config.resource_group, "sandboxGroups", config.sandbox_group,
             "sandboxes", sandbox_id, "exec", "stream"]
    return (f"wss://management.{config.location}.azuredevcompute.io/"
            + "/".join(quote(part, safe="") for part in parts)
            + "?api-version=" + quote(getattr(config, "api_version", API_VERSION), safe=""))


def bridge_command(command: str) -> str:
    source = files("aca_tunnel").joinpath("bridge.py").read_text(encoding="utf-8")
    encoded = base64.b64encode(source.encode()).decode("ascii")
    loader = "import base64;exec(compile(base64.b64decode(" + repr(encoded) + "),'<aca-bridge>','exec'))"
    return ("stty raw -echo && exec python3 -u -c " + shlex.quote(loader)
            + " " + shlex.quote(command))


def _object(raw, label):
    try:
        value = json.loads(raw)
    except (ValueError, TypeError, UnicodeError) as exc:
        raise ProtocolError(f"Invalid {label} JSON") from exc
    if not isinstance(value, dict) or not isinstance(value.get("type"), str):
        raise ProtocolError(f"Invalid {label} object")
    return value


def _data(frame, label):
    value = frame.get("data")
    if not isinstance(value, str):
        raise ProtocolError(f"Invalid {label} data")
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, UnicodeError, binascii.Error) as exc:
        raise ProtocolError(f"Invalid {label} base64") from exc


def _status(value):
    if type(value) is not int or not 0 <= value <= 255:
        raise ProtocolError("Invalid bridge exit status")
    return value


class _AcaSession:
    def __init__(self, ws, closed_error):
        self._ws = ws
        self._closed_error = closed_error
        self._pending = bytearray()
        self._events = deque()
        self._ready = False

    def _send_frame(self, frame):
        wire = (json.dumps(frame, separators=(",", ":")) + "\n").encode("ascii")
        self._ws.send(json.dumps({"type": "stdin", "data": base64.b64encode(wire).decode("ascii")}))

    def send(self, data: bytes) -> None:
        # Session callers need not know the bridge's maximum frame size.
        for offset in range(0, len(data), 4096):
            payload = base64.b64encode(data[offset:offset + 4096]).decode("ascii")
            self._send_frame({"type": "stdin", "data": payload})

    def close_stdin(self) -> None:
        self._send_frame({"type": "closeStdin"})

    def abort(self) -> None:
        # Avoid the WebSocket send lock so cancellation can interrupt sendall.
        raw_socket = getattr(self._ws, "socket", None)
        try:
            if raw_socket is not None:
                raw_socket.shutdown(socket.SHUT_RDWR)
            else:
                self._ws.close()
        except OSError:
            pass

    def _decode_stdout(self, data):
        offset = 0
        while offset < len(data):
            newline = data.find(b"\n", offset)
            end = len(data) if newline < 0 else newline
            if len(self._pending) + end - offset > MAX_FRAME_BYTES:
                raise ProtocolError("Bridge frame exceeds size limit")
            self._pending.extend(data[offset:end])
            if newline < 0:
                break
            line = bytes(self._pending)
            self._pending.clear()
            offset = newline + 1
            if not self._ready:
                if line + b"\n" != READY:
                    raise ProtocolError("Unexpected output before ACA bridge readiness")
                self._ready = True
                self._events.append(ExecEvent("ready"))
                continue
            message = _object(line, "bridge")
            kind = message["type"]
            if kind in ("stdout", "stderr"):
                if set(message) != {"type", "data"}:
                    raise ProtocolError("Invalid bridge output frame")
                self._events.append(ExecEvent(kind, data=_data(message, "bridge")))
            elif kind == "exit_code" and set(message) == {"type", "exitCode"}:
                self._events.append(ExecEvent("exit", exit_code=_status(message["exitCode"])))
                if offset != len(data):
                    raise ProtocolError("Data after bridge exit status")
            elif kind == "error":
                raise ProtocolError("Remote bridge failed")
            else:
                raise ProtocolError("Unknown or invalid bridge output frame")

    def receive(self, timeout: float | None = None) -> ExecEvent:
        deadline = None if timeout is None else time.monotonic() + timeout
        while not self._events:
            remaining = None if deadline is None else deadline - time.monotonic()
            if remaining is not None and remaining <= 0:
                raise TimeoutError("Timed out waiting for ACA exec output")
            try:
                raw = self._ws.recv(timeout=remaining)
            except self._closed_error as exc:
                raise EOFError("ACA exec WebSocket closed before command exit") from exc
            frame = _object(raw, "ACA exec")
            kind = frame["type"]
            if kind == "error":
                raise RuntimeError("ACA exec reported a service error")
            if kind == "exit_code":
                raise ProtocolError("ACA exec ended without command exit status")
            if kind == "stderr":
                self._events.append(ExecEvent("stderr", data=_data(frame, "ACA exec")))
            elif kind == "stdout":
                self._decode_stdout(_data(frame, "ACA exec"))
            # Other kinds are ACA control notifications, outside our protocol.
        return self._events.popleft()


class AcaExec:
    """Authenticated streaming exec for an existing ACA sandbox.

    Target supplies subscription_id, resource_group, sandbox_group, location
    and optionally api_version. credential.get_token(scope).token supplies the bearer
    token; credential creation/disposal belong to the caller. This adapter
    performs no login, provisioning or resume and requires no Azure SDK.
    """

    def __init__(self, target, sandbox_id: str, credential, *, open_timeout=30, close_timeout=3):
        for name, value in (("open_timeout", open_timeout), ("close_timeout", close_timeout)):
            if (isinstance(value, bool) or not isinstance(value, (int, float))
                    or not math.isfinite(value) or value <= 0):
                raise ValueError(f"{name} must be a positive finite number")
        self.target = target
        self.sandbox_id = sandbox_id
        self.credential = credential
        self.open_timeout = open_timeout
        self.close_timeout = close_timeout

    @contextmanager
    def open(self, command: str) -> Iterator[ExecSession]:
        """Open WSS and launch the raw-PTY bridge, yielding decoded events.

        Closing the context releases the exec PTY. Its remote bridge cleans up
        an unfinished child process group when the carrier disconnects.
        """
        connect, truststore, closed_error = _dependencies()
        url = websocket_url(self.target, self.sandbox_id)
        token = self.credential.get_token(TOKEN_SCOPE).token
        context = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        with connect(url, ssl=context,
                     additional_headers={"Authorization": "Bearer " + token},
                     open_timeout=self.open_timeout, close_timeout=self.close_timeout,
                     max_size=MAX_WEBSOCKET_BYTES, ping_interval=20, ping_timeout=60) as ws:
            session = _AcaSession(ws, closed_error)
            try:
                ws.send(json.dumps({"type": "start", "start": {
                    "command": "/bin/sh", "args": ["-c", bridge_command(command)],
                    "tty": True, "stdin": True, "height": 24, "width": 80,
                }}))
                yield session
            except BaseException:
                session.abort()
                raise
