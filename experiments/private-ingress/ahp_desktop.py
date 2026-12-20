"""Explicit public ACI management hop for a workstation without private routing."""

import asyncio
import base64
import json
from pathlib import Path
import signal
import sys

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from aca_tunnel.agent_host import Client, ROOT, model_id
from aca_tunnel.providers.ahp import listener


async def wait_for_stop():
    """Ctrl+C is a normal completion only after the desktop probe has succeeded."""
    loop = asyncio.get_running_loop()
    done = asyncio.Event()
    previous = signal.getsignal(signal.SIGINT)
    loop.add_signal_handler(signal.SIGINT, done.set)
    try:
        print("PASS desktop relay, AHP initialize and model discovery. Ready for VS Code.", flush=True)
        await asyncio.wait_for(done.wait(), 1100)
    except asyncio.TimeoutError:
        print("Desktop trial time limit reached")
    finally:
        loop.remove_signal_handler(signal.SIGINT)
        signal.signal(signal.SIGINT, previous)


async def desktop(trial):
    target = trial.folder / "target.json"
    target.write_text(
        json.dumps(dict(subscription=trial.sub, rg=trial.rg, run=trial.run, region=trial.region))
    )

    async def handle(local):
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-B",
            str(Path(__file__).with_name("mac_proxy.py")),
            "--session",
            "ahp",
            "--target",
            str(target),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            limit=24 * 1024 * 1024,
        )

        async def upload():
            async for message in local:
                process.stdin.write(base64.b64encode(message.encode()) + b"\n")
                await process.stdin.drain()

        async def download():
            while line := await process.stdout.readline():
                await local.send(base64.b64decode(line.strip(), validate=True).decode())

        tasks = [asyncio.create_task(upload()), asyncio.create_task(download())]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except (ConnectionClosed, OSError, ValueError):
            print("Desktop management session ended", file=sys.stderr)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if process.returncode is None:
                process.terminate()
            await process.wait()

    print("Opt-in public ACI management hop. Close the editor and press Ctrl+C to delete the trial.")
    async with listener(handle, trial.folder / "desktop") as profile:
        (host,) = json.loads((profile / "User/settings.json").read_text())["chat.remoteAgentHosts"]
        async with connect(
            host["address"] + "/?tkn=" + host["connectionToken"], proxy=None, max_size=16 * 1024 * 1024
        ) as socket:
            probe = Client(socket)
            await asyncio.wait_for(probe.initialize(), 65)
            if not model_id(await asyncio.wait_for(probe.state(ROOT), 20)):
                raise RuntimeError("Desktop model unavailable")
        await wait_for_stop()


def serve_desktop(trial):
    asyncio.run(desktop(trial))
