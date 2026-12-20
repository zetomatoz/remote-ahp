"""ACI-side test of the installed CLI path against a real remote Agent Host."""

import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import socket
import ssl
import subprocess
import sys
import time
from uuid import uuid4

from websockets.asyncio.client import connect

from aca_tunnel.agent_host import Client, PROVIDER, ROOT, model_id
from aca_tunnel.ingress import check_destination
from probe import check, token, upgrade

COMMAND = "dotnet test --no-restore --filter AnonymousGet"
PROMPT = (
    "Run bash exactly once with these two JSON fields and no other arguments: "
    f'{{"command":"{COMMAND}","description":"Run AnonymousGet once"}}. '
    "Use the current directory. Do not edit, retry or use other tools. "
    "Report the test name, expected and actual HTTP status codes and exit code from the output."
)


def negative_checks(host, ip, identity):
    check_destination(host, ip)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    for bearer, expected in [(None, 401), ("invalid", 401), (token(identity), 403)]:
        with socket.create_connection((ip, 443), timeout=15) as raw:
            with context.wrap_socket(raw, server_hostname=host) as sock, sock.makefile("rb") as stream:
                code, _ = upgrade(sock, stream, host, bearer, path="/")
                check(code == expected, "unexpected ingress control response")
    print("PASS private DNS, Entra controls 401/401, missing host credential 403")


def exact_command(action):
    args = json.loads(action["toolInput"])
    return (
        isinstance(args, dict)
        and isinstance(args.get("command"), str)
        and args["command"].strip() == COMMAND
        and set(args) <= {"command", "description", "mode", "initial_wait", "timeout"}
        and args.get("mode", "sync") == "sync"
        and all(
            type(args[k]) in (int, float) and 0 <= args[k] <= 120000
            for k in ("timeout", "initial_wait")
            if k in args
        )
        and any(o["id"] == "allow-once" and o["kind"] == "approve" for o in action["options"])
    )


async def run_test(ws):
    client = Client(ws)
    await client.initialize()
    model = model_id(await client.state(ROOT))
    check(model, "No unambiguous registered model")
    print("PASS AHP 1.2.0 and private gpt-5-nano registration")
    session, turn = "ahp-session:/" + str(uuid4()), str(uuid4())
    await client.request(
        "createSession",
        channel=session,
        provider=PROVIDER,
        config=dict(isolation="folder"),
        workingDirectories=["file:///workspace"],
    )
    chat = (await client.state(session))["defaultChat"]
    await client.state(chat)
    await client.dispatch(
        chat,
        type="chat/turnStarted",
        turnId=turn,
        startedAt=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        message=dict(text=PROMPT, origin=dict(kind="user"), model=dict(id=model)),
    )
    tool = None
    approved = confirmed = finished = False
    async for message in ws:
        params = json.loads(message).get("params", {})
        a = params.get("action", {})
        if params.get("channel") != chat or a.get("turnId") != turn:
            continue
        kind = a["type"]
        if kind == "chat/toolCallStart":
            check(tool is None and a["toolName"] == "bash", "unexpected tool or retry")
            tool = a["toolCallId"]
        elif kind == "chat/toolCallReady" and a.get("confirmationTitle"):
            check(tool and a["toolCallId"] == tool and not approved, "unexpected approval")
            if not exact_command(a):
                args = json.loads(a["toolInput"])
                print(
                    "FAIL command match",
                    str(args.get("command")).strip() == COMMAND,
                    "extra fields",
                    len(set(args) - {"command", "description"}),
                    "sync",
                    args.get("mode", "sync") == "sync",
                    "allow-once",
                    any(o["id"] == "allow-once" for o in a["options"]),
                )
                raise RuntimeError("approval refused")
            await client.dispatch(
                chat,
                type="chat/toolCallConfirmed",
                turnId=turn,
                toolCallId=tool,
                approved=True,
                confirmed="setting",
                selectedOptionId="allow-once",
            )
            approved = True
        elif kind == "chat/toolCallConfirmed":
            check(
                approved
                and a["toolCallId"] == tool
                and a["approved"] is True
                and a["selectedOptionId"] == "allow-once",
                "unmatched approval",
            )
            confirmed = True
        elif kind == "chat/toolCallComplete":
            check(confirmed and not finished and a["toolCallId"] == tool, "unapproved execution")
            result = a["result"]
            (terminal,) = [v["result"] for v in result["content"] if v["type"] == "terminal"]
            output = terminal["preview"]
            check(
                result["success"] is True
                and terminal["exitCode"] == 1
                and "AccessTests.AnonymousGet" in output
                and re.search(r"Expected:\s+401\b", output)
                and re.search(r"Actual:\s+200\b", output),
                "missing expected test failure",
            )
            finished = True
        elif kind in ("chat/error", "chat/turnCancelled"):
            raise RuntimeError("AHP turn failed")
        elif kind == "chat/turnComplete":
            check(finished, "missing completed tool")
            response = (await client.state(chat))["turns"][-1]["responseParts"][-1]["content"]
            check(all(x in response for x in ("AnonymousGet", "401", "200")), "incorrect agent reply")
            print("PASS one approval, AnonymousGet expected 401 actual 200, exit 1 and agent reply")
            return
    raise RuntimeError("client disconnected before completion")


async def smoke(url):
    async with connect(url, proxy=None, max_size=16 * 1024 * 1024) as ws:
        await run_test(ws)


def main():
    opts = json.loads(Path("options.json").read_text())
    dest = opts["target"]
    negative_checks(dest["host"], dest["ip"], opts["identity"])
    Path("sessions.json").write_text(json.dumps({"trial": dest}))
    args = [
        sys.executable,
        "-m",
        "aca_tunnel",
        "--session",
        "trial",
        "--sessions-file",
        "sessions.json",
        "--identity",
        opts["identity"],
        "--connection-token-file",
        "host.key",
        "--foundry-account",
        opts["account"],
        "--profile-dir",
        "profile",
    ]
    child = subprocess.Popen(args)
    try:
        path = Path("profile/User/settings.json")
        for _ in range(300):
            check(child.poll() is None, "CLI stopped")
            if path.exists() and path.stat().st_size:
                break
            time.sleep(0.25)
        (host,) = json.loads(path.read_text())["chat.remoteAgentHosts"]
        url = host["address"] + "/?tkn=" + host["connectionToken"]
        if opts["desktop"]:
            from desktop import standby

            standby(child)
        else:
            asyncio.run(asyncio.wait_for(smoke(url), 150))
    finally:
        child.terminate()
        child.wait(timeout=10)


if __name__ == "__main__":
    # Neither the host key nor application error bodies belong in ACI logs.
    try:
        main()
    except Exception as exc:
        print("FAIL", type(exc).__name__, str(exc) if type(exc) is RuntimeError else "")
        sys.exit(1)
