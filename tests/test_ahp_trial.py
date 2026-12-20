"""Exercise the live test's approval and result checks without a cloud account."""

import asyncio
import importlib
import json
import signal
import subprocess
import sys
from pathlib import Path

import pytest
from websockets.asyncio.server import serve

from aca_tunnel.agent_host import SOURCE


@pytest.fixture
def trial(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "experiments/private-ingress"))
    return importlib.import_module("ahp.client")


def request(command, **extra):
    return dict(
        toolInput=json.dumps(dict(command=command, **extra)),
        options=[{"id": "allow-once", "kind": "approve"}],
    )


def test_restrict_tool_input(trial):
    cmd = trial.COMMAND
    assert trial.exact_command(request(cmd, description="test", mode="sync", initial_wait=500))
    for extra in [
        dict(mode="async"),
        dict(timeout=-1),
        dict(initial_wait=True),
        dict(timeout=999999),
        dict(env={"PATH": "/tmp"}),
        dict(cwd="/"),
    ]:
        assert not trial.exact_command(request(cmd, **extra))
    for command in [cmd + "; true", cmd + "\nwhoami", "cd / && " + cmd, "dotnet test", ""]:
        assert not trial.exact_command(request(command))
    assert not trial.exact_command(dict(request(cmd), options=[dict(id="allow-always", kind="approve")]))


@pytest.mark.parametrize(
    "case", ["ok", "wrong-command", "wrong-turn", "wrong-tool", "exit-zero", "no-output"]
)
def test_scripted_agent(trial, case):
    approvals = []

    async def host(ws):
        chat = "ahp-chat:/trial"
        turn = None
        finished = False

        async def event(kind, **fields):
            data = dict(type="chat/" + kind, turnId=turn, **fields)
            await ws.send(
                json.dumps(dict(jsonrpc="2.0", method="action", params=dict(channel=chat, action=data)))
            )

        async for raw in ws:
            msg = json.loads(raw)
            params = msg["params"]
            if msg["method"] == "dispatchAction":
                action = params["action"]
                if action["type"] == "chat/turnStarted":
                    turn = action["turnId"]
                    tool = "edit" if case == "wrong-tool" else "bash"
                    await event("toolCallStart", toolCallId="t", toolName=tool)
                    await event("toolCallReady", toolCallId="t", confirmed="not-needed")
                    cmd = "ls" if case == "wrong-command" else trial.COMMAND
                    if case == "wrong-turn":
                        turn = "other"
                    await event("toolCallReady", toolCallId="t", confirmationTitle="Run?", **request(cmd))
                    if case == "wrong-turn":
                        return
                else:
                    approvals.append(action)
                    await event(
                        "toolCallConfirmed", toolCallId="t", approved=True, selectedOptionId="allow-once"
                    )
                    preview = (
                        "" if case == "no-output" else "AccessTests.AnonymousGet\nExpected: 401\nActual: 200"
                    )
                    terminal = dict(preview=preview, exitCode=0 if case == "exit-zero" else 1)
                    result = dict(success=True, content=[dict(type="terminal", result=terminal)])
                    await event("toolCallComplete", toolCallId="t", result=result)
                    await event("turnComplete")
                    finished = True
                continue
            if msg["method"] == "initialize":
                result = dict(protocolVersion="1.2.0")
            elif msg["method"] == "createSession":
                result = {}
            elif params["channel"] == "ahp-root://":
                result = dict(
                    modelSources=[dict(id=SOURCE)],
                    agents=[dict(provider="copilotcli", models=[dict(id="modelsource~ab/gpt-5-nano")])],
                )
            elif params["channel"] == chat and finished:
                result = dict(turns=[dict(responseParts=[dict(content="AnonymousGet expected 401 got 200")])])
            else:
                result = dict(defaultChat=chat)
            await ws.send(json.dumps(dict(jsonrpc="2.0", id=msg["id"], result=result)))

    async def exercise():
        async with serve(host, "127.0.0.1", 0) as server:
            uri = "ws://127.0.0.1:" + str(server.sockets[0].getsockname()[1])
            if case == "ok":
                await trial.smoke(uri)
            else:
                with pytest.raises(RuntimeError):
                    await trial.smoke(uri)

    asyncio.run(asyncio.wait_for(exercise(), 5))
    if case in {"wrong-command", "wrong-turn", "wrong-tool"}:
        assert not approvals
    else:
        (approved,) = approvals
        assert approved["selectedOptionId"] == "allow-once" and approved["toolCallId"] == "t"


def test_desktop_interrupt_is_success_after_readiness():
    # Signal a separate process. Leave pytest and its own signal handlers untouched.
    path = Path(__file__).resolve().parents[1] / "experiments/private-ingress"
    code = (
        "import sys,asyncio;sys.path.insert(0,sys.argv[1]);"
        "from ahp_desktop import wait_for_stop;asyncio.run(wait_for_stop())"
    )
    with subprocess.Popen([sys.executable, "-B", "-c", code, str(path)], stdout=subprocess.PIPE) as child:
        try:
            assert child.stdout.readline().startswith(b"PASS desktop relay")
            child.send_signal(signal.SIGINT)
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()
