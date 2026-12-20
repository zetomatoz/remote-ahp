"""Ephemeral ACI-side entrypoint for the explicitly public Mac test only."""
import base64
import json
import os
from pathlib import Path
import re
import sys
import time
from types import SimpleNamespace
from uuid import UUID

from aca_tunnel.sessions import resolve
from pair_checks import _denials
from probe import check, private_target
from ssh_client import fetch


def run(options):
    root = Path.cwd()
    os.umask(0o077)
    identity = str(UUID(options["identity"]))
    check(re.fullmatch(r"/tmp/[A-Za-z0-9_-]+", str(root)), "Unexpected working directory")
    names = list(options["sessions"])
    check(set(names) == {"fix", "tests"} or
          (len(names) == 1 and re.fullmatch("[a-z][a-z0-9-]{0,30}", names[0])), "Unexpected task")
    session_map = root / "sessions.json"
    session_map.write_text(json.dumps(options["sessions"]))
    for name, item in options["sessions"].items():
        private_target(*resolve(session_map, name))
        fetch(SimpleNamespace(identity=identity, **item))
    time.sleep(3)
    for item in options["sessions"].values():
        _denials(item)
    for name in names:
        # Only start the pinned named proxy after the PTY stops echoing.
        path = Path("/tmp/aca-" + name)
        with path.open("x") as f:
            f.write(f"""#!{sys.executable} -I
import os, sys, tty, base64, time, subprocess
tty.setraw(0)
os.chdir({str(root)!r})
os.environ["PATH"] = os.getcwd() + ":/usr/local/bin:/usr/bin:/bin"
sys.path.insert(0, os.getcwd())
sys.argv = ["aca-tunnel", "--transport", "wstunnel", "--session", "{name}", "--sessions-file", "sessions.json", "--identity", "{identity}"]
runner = 'import sys; sys.path.insert(0, sys.argv.pop(1)); from aca_tunnel.cli import main; raise SystemExit(main())'
process = subprocess.Popen([sys.executable, "-I", "-c", runner, os.getcwd(), *sys.argv[1:]],
                           stdin=0, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
reader = process.stdout.fileno()
os.write(1, b"ACA_READY\\n")
seq = 0
while chunk := os.read(reader, 1024):
    packet = str(seq).encode() + b":" + base64.b64encode(chunk) + b"\\n"
    while packet:
        packet = packet[os.write(1, packet):]
    seq += 1
    time.sleep(.003)
raise SystemExit(process.wait())
""")
        path.chmod(0o700)
    print("READY verified DNS and private policies", flush=True)
    time.sleep(1800)


if __name__ == "__main__":
    run(json.loads(base64.b64decode(sys.argv[1])))
