"""Optional ACI management terminal to the same loopback AHP listener as the smoke test."""

import asyncio
import base64
import json
import os
from pathlib import Path
import sys
import tty

from websockets.asyncio.client import connect


def standby(child):
    entry = Path("/tmp/aca-ahp")
    with entry.open("x") as out:
        out.write(f"""#!{sys.executable} -I
import os,sys
os.chdir({str(Path.cwd())!r})
sys.path.insert(0,os.getcwd())
from desktop import main
main()
""")
    entry.chmod(0o700)
    print("READY desktop", flush=True)
    child.wait(timeout=1200)
    raise RuntimeError("CLI stopped")


async def bridge():
    (host,) = json.loads(Path("profile/User/settings.json").read_text())["chat.remoteAgentHosts"]
    async with connect(
        host["address"] + "/?tkn=" + host["connectionToken"], proxy=None, max_size=16 * 1024 * 1024
    ) as ws:
        reader = asyncio.StreamReader(limit=24 * 1024 * 1024)
        await asyncio.get_running_loop().connect_read_pipe(
            lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer
        )

        async def upload():
            while line := await reader.readline():
                await ws.send(base64.b64decode(line.strip(), validate=True).decode())
            await ws.close()

        os.write(1, b"ACA_READY\n")
        task = asyncio.create_task(upload())
        try:
            seq = 0
            async for msg in ws:
                data = base64.b64encode(msg.encode()) + b"\n"
                for i in range(0, len(data), 1024):
                    packet = str(seq).encode() + b":" + base64.b64encode(data[i : i + 1024]) + b"\n"
                    while packet:
                        packet = packet[os.write(1, packet) :]
                    seq += 1
                    await asyncio.sleep(0.003)
        finally:
            task.cancel()


def main():
    tty.setraw(0)
    asyncio.run(bridge())
