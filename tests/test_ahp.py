"""Real loopback WebSockets. Only Azure identity and the private route are simulated."""

import asyncio
from contextlib import suppress
import json
import ssl
import subprocess
from unittest.mock import patch

import pytest
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed, InvalidStatus

from aca_tunnel import agent_host, cli
from aca_tunnel.providers import ahp

HOST = "p8080.env.eastus2.azurecontainerapps.io"
IP = "10.203.1.8"
KEY = "private-host-token-0123456789"


@pytest.fixture
def token(tmp_path):
    path = tmp_path / "host.key"
    path.write_text(KEY + "\n")
    path.chmod(0o600)
    return path


def test_private_key_file(token):
    assert ahp.read_token(token) == KEY
    link = token.with_name("link")
    link.symlink_to(token)
    with pytest.raises(OSError):
        ahp.read_token(link)
    token.chmod(0o644)
    with pytest.raises(ValueError):
        ahp.read_token(token)
    token.chmod(0o600)
    for data in ["", "short", KEY + "\ninjected", "X" * 1025, KEY + "?tkn=bad"]:
        token.write_text(data)
        with pytest.raises(ValueError):
            ahp.read_token(token)


def test_credentials_never_printed_or_retried(token, capsys):
    with (
        patch.object(ahp.ingress, "check_destination"),
        patch.object(ahp.ingress, "ingress_token", side_effect=RuntimeError(KEY)),
        patch.object(cli.wstunnel, "run") as fallback,
        pytest.raises(SystemExit) as exc,
    ):
        cli.main(
            ["--host", HOST, "--ip", IP, "--connection-token-file", str(token), "--foundry-account", "sample"]
        )
    assert "registration" in str(exc.value) and KEY not in str(exc.value)
    assert KEY not in capsys.readouterr().err
    fallback.assert_not_called()


@pytest.fixture
def tls(tmp_path, monkeypatch):
    cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=" + HOST,
            "-addext",
            "subjectAltName=DNS:" + HOST,
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        check=True,
        capture_output=True,
    )
    monkeypatch.setenv("SSL_CERT_FILE", str(cert))
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:1")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    return ctx


def test_private_wss_round_trip_and_reconnect(tls, token, tmp_path, capsys):
    async def exercise():
        handshakes, messages, names = [], [], []
        tls.set_servername_callback(lambda sock, name, ctx: names.append(name))

        async def upstream(ws):
            handshakes.append(
                (ws.request.path, ws.request.headers["Host"], ws.request.headers["Authorization"])
            )
            async for message in ws:
                messages.append(message)
                await ws.send(json.dumps(dict(jsonrpc="2.0", id=1, result=dict(protocolVersion="1.0.0"))))

        profile = tmp_path / "isolated"
        loop = asyncio.get_running_loop()
        original = loop.create_connection
        async with serve(upstream, "127.0.0.1", 0, ssl=tls) as remote:

            async def route(factory, host, port, **kwargs):
                if host == IP:
                    assert port == 443 and kwargs["server_hostname"] == HOST
                    assert kwargs["ssl"].check_hostname and kwargs["ssl"].verify_mode == ssl.CERT_REQUIRED
                    host, port = "127.0.0.1", remote.sockets[0].getsockname()[1]
                return await original(factory, host, port, **kwargs)

            target = ahp.Target(HOST, IP, None, token)
            with (
                patch.object(loop, "create_connection", side_effect=route),
                patch("socket.getaddrinfo", return_value=[(2, 1, 6, "", (IP, 443))]),
                patch.object(
                    ahp.ingress, "ingress_token", side_effect=["first.bearer", "second.bearer"]
                ) as auth,
            ):
                task = asyncio.create_task(ahp.start(target, profile, None))
                try:
                    settings = profile / "User/settings.json"
                    while not settings.exists():
                        await asyncio.sleep(0.01)
                    (host,) = json.loads(settings.read_text())["chat.remoteAgentHosts"]
                    assert settings.stat().st_mode & 0o077 == 0
                    assert KEY not in settings.read_text() and "bearer" not in settings.read_text()
                    address = host["address"]
                    assert address.startswith("ws://127.0.0.1:") and host["connectionToken"] != KEY
                    for bad in ("", "/?tkn=wrong", "/?tkn=" + host["connectionToken"] + "&tkn=bad"):
                        with pytest.raises(InvalidStatus) as error:
                            async with connect(address + bad, proxy=None):
                                pytest.fail("unauthorized local upgrade")
                        assert error.value.response.status_code == 403
                    auth.assert_not_called()
                    payload = json.dumps(
                        dict(
                            jsonrpc="2.0", id=1, method="initialize", params=dict(protocolVersions=["1.0.0"])
                        )
                    )
                    for _ in range(2):
                        async with connect(address + "/?tkn=" + host["connectionToken"], proxy=None) as ws:
                            await ws.send(payload)
                            assert json.loads(await ws.recv())["result"]["protocolVersion"] == "1.0.0"
                            await ws.send(b"binary")
                            with pytest.raises(ConnectionClosed):
                                await ws.recv()
                    assert messages == [payload, payload] and names == [HOST, HOST]
                    assert handshakes == [
                        ("/?tkn=" + KEY, HOST, "Bearer " + name + ".bearer") for name in ("first", "second")
                    ]
                    diagnostic = capsys.readouterr()
                    assert not diagnostic.out and not any(
                        secret in diagnostic.err for secret in (KEY, "bearer", host["connectionToken"])
                    )
                finally:
                    task.cancel()
                    with suppress(asyncio.CancelledError):
                        await task

    asyncio.run(asyncio.wait_for(exercise(), 10))


def test_no_redirects(tls, token):
    async def exercise():
        paths = []

        def redirect(conn, request):
            paths.append(request.path)
            response = conn.respond(307, "Redirect")
            response.headers["Location"] = "/untrusted"
            return response

        async with serve(None, "127.0.0.1", 0, ssl=tls, process_request=redirect) as server:
            loop = asyncio.get_running_loop()
            original = loop.create_connection

            async def route(factory, host, port, **kwargs):
                return await original(factory, "127.0.0.1", server.sockets[0].getsockname()[1], **kwargs)

            with (
                patch.object(loop, "create_connection", side_effect=route),
                patch.object(ahp.ingress, "check_destination"),
                patch.object(ahp.ingress, "ingress_token", return_value="token"),
                pytest.raises(InvalidStatus),
            ):
                async with ahp.Target(HOST, IP, None, token).open():
                    pytest.fail("followed redirect")
            assert paths == ["/?tkn=" + KEY]

    asyncio.run(exercise())


def test_profile_refuses_existing_directory(tmp_path):
    with pytest.raises(FileExistsError):
        ahp.write_profile(tmp_path, 1, KEY)


def test_registration_protocol_and_keepalive():
    class ScriptedHost:
        def __init__(self):
            self.messages = []
            self.responses = iter(
                [
                    {"protocolVersion": "1.2.0"},
                    {},
                    {
                        "modelSources": [{"id": agent_host.SOURCE}],
                        "agents": [
                            {"provider": "copilotcli", "models": [{"id": "modelsource~123abc/gpt-5-nano"}]}
                        ],
                    },
                    {},
                ]
            )

        async def send(self, message):
            self.messages.append(json.loads(message))

        async def recv(self):
            return json.dumps(dict(jsonrpc="2.0", id=self.messages[-1]["id"], result=next(self.responses)))

    async def exercise():
        host = ScriptedHost()
        client = agent_host.Client(host)
        with patch.object(asyncio, "sleep"):
            await agent_host.register(client, "sample")
            action = host.messages[2]["params"]["action"]
            assert action["retention"] == "contributingClient" and action["provider"] == "copilotcli"
            definition = action["registration"]["definition"]
            assert definition["requiresCredential"] is False
            assert (
                definition["models"][0]["endpoint"]["baseUrl"]
                == "https://sample.services.ai.azure.com/openai/v1"
            )
            with pytest.raises(RuntimeError, match="Lost Foundry"):
                await agent_host.maintain(client)

    asyncio.run(exercise())
