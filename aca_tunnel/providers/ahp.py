"""Private AHP over WSS with a separate, authenticated loopback listener for VS Code."""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shlex
import ssl
import stat
import sys
import tempfile
from urllib.parse import urlencode

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed, InvalidStatus

from .. import agent_host, ingress

# Wire debug logs can contain both the bearer header and the WebSocket request target.
QUIET = logging.Logger("aca-tunnel.private")
QUIET.disabled = True
OPTIONS = dict(logger=QUIET, compression=None, max_size=16 * 1024 * 1024, ping_interval=7, close_timeout=3)


class DirectConnect(connect):
    def process_redirect(self, exc):
        # Never replay the authorization header or Agent Host credential on a redirect.
        return exc


def read_token(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("expected a private token file")
        raw = f.read(1026)
    if not re.fullmatch(rb"[a-zA-Z0-9._~-]{16,1024}\n?", raw):
        raise ValueError("invalid Agent Host key")
    return raw.rstrip(b"\n").decode("ascii")


@dataclass(frozen=True)
class Target:
    host: str
    ip: str
    identity: str | None
    token_file: Path

    def check(self):
        ingress.check_destination(self.host, self.ip)
        return read_token(self.token_file)

    @asynccontextmanager
    async def open(self):
        # Resolve before acquiring either credential. Recheck on every desktop reconnect.
        key = await asyncio.to_thread(self.check)
        bearer = await asyncio.to_thread(ingress.ingress_token, self.identity)
        ingress.validate_bearer(bearer)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        uri = f"wss://{self.host}/?" + urlencode({"tkn": key})
        async with DirectConnect(
            uri,
            host=self.ip,
            port=443,
            ssl=context,
            server_hostname=self.host,
            proxy=None,
            additional_headers={"Authorization": "Bearer " + bearer},
            **OPTIONS,
        ) as socket:
            yield socket


async def relay(left, right):
    async def copy(source, destination):
        async for message in source:
            if not isinstance(message, str):
                raise ValueError("expected AHP text")
            envelope = json.loads(message)
            if not isinstance(envelope, dict) or envelope.get("jsonrpc") != "2.0":
                raise ValueError("expected JSON-RPC 2.0")
            await destination.send(message)

    tasks = [asyncio.create_task(copy(left, right)), asyncio.create_task(copy(right, left))]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def write_profile(folder, port, token):
    if folder is None:
        folder = Path(tempfile.mkdtemp(prefix="aca-agent-"))
    else:
        folder = folder.absolute()
        folder.mkdir(mode=0o700)
    user = folder / "User"
    user.mkdir(mode=0o700)
    settings = {
        "chat.remoteAgentHostsEnabled": True,
        "chat.remoteAgentHostsAutoConnect": True,
        "chat.remoteAgentHosts": [
            dict(name="ACA Agent", address=f"ws://127.0.0.1:{port}", connectionToken=token)
        ],
        "chat.agentHost.enabled": True,
        "chat.agentHost.byokModels.enabled": True,
        "chat.agentHost.byokModels.directEndpoints.enabled": True,
        "chat.tools.terminal.enableAutoApprove": False,
        "extensions.autoUpdate": False,
        "telemetry.telemetryLevel": "off",
    }
    path = user / "settings.json"
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump(settings, file, indent=2)
    return folder


@asynccontextmanager
async def listener(handler, folder):
    token = secrets.token_hex(32)

    def authorize(connection, request):
        if not secrets.compare_digest(request.path.encode(), f"/?tkn={token}".encode()):
            return connection.respond(403, "Forbidden\n")

    async with serve(handler, "127.0.0.1", 0, process_request=authorize, **OPTIONS) as server:
        port = server.sockets[0].getsockname()[1]
        profile = write_profile(folder, port, token)
        print("AHP ready. Open the isolated profile and select ACA Agent.", file=sys.stderr)
        print(
            shlex.join(
                [
                    "code",
                    "--agents",
                    "--user-data-dir",
                    str(profile),
                    "--extensions-dir",
                    str(profile / "extensions"),
                ]
            ),
            file=sys.stderr,
            flush=True,
        )
        yield profile


def diagnostic(stage, exc):
    status = f" (HTTP {exc.response.status_code})" if isinstance(exc, InvalidStatus) else ""
    return f"aca-tunnel: {stage} failed{status}"


async def start(target, folder, account):
    async def desktop(local):
        try:
            async with target.open() as upstream:
                await relay(local, upstream)
        except ConnectionClosed as exc:
            await local.close(1011, "AHP disconnected")
            print(diagnostic("AHP connection", exc), file=sys.stderr)
        except Exception as exc:
            await local.close(1011, "Private connection failed")
            print(diagnostic("private AHP forwarding", exc), file=sys.stderr)

    stage = "private endpoint or token file verification"
    try:
        await asyncio.to_thread(target.check)
        async with AsyncExitStack() as stack:
            if account:
                stage = "Foundry model registration"
                client = agent_host.Client(await stack.enter_async_context(target.open()))
                await asyncio.wait_for(agent_host.register(client, account), 30)
            stage = "new profile or loopback listener setup"
            await stack.enter_async_context(listener(desktop, folder))
            if account:
                stage = "Foundry registration keepalive"
                await agent_host.maintain(client)
            else:
                await asyncio.Future()
    except Exception as exc:
        raise SystemExit(diagnostic(stage, exc)) from None


def run(host, ip, identity, token_file, folder, account):
    try:
        asyncio.run(start(Target(host, ip, identity, token_file), folder, account))
    except KeyboardInterrupt:
        pass
    return 0
