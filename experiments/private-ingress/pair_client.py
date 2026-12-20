"""One-shot Azure client. Generate two keys locally, publish only the public halves."""
import base64
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time
from types import SimpleNamespace
from uuid import UUID

from aca_tunnel.sessions import resolve
from pair_checks import run_checks
from probe import check, private_target
from ssh_client import fetch


def configure(folder, sessions, pins, run_id, identity=None):
    """Prepare a private SSH config without changing ~/.ssh or storing a token."""
    folder = folder.resolve()
    check(re.fullmatch("[0-9a-f]{12}", run_id), "Invalid run ID")
    check(set(sessions) == set(pins) == {"fix", "tests"}, "Expected two sessions")
    check(len(set(pins.values())) == 2, "Repeated SSH host key")
    check(re.fullmatch(r"[/a-zA-Z0-9._-]+", str(folder)), "Use a simple absolute path")
    session_map = folder / "sessions.json"
    with session_map.open("x") as fh:
        json.dump(sessions, fh)
    aliases, known, config = {}, [], []
    for name in ("fix", "tests"):
        check(set(sessions[name]) == {"host", "ip", "sandbox_id"}, "Sharing disabled")
        host, ip = resolve(session_map, name)
        private_target(host, ip)
        key = pins[name]
        check(re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]{68}", key), "Invalid server key")
        alias = aliases[name] = f"aca-{run_id}-{name}"
        known.append(f"{alias} {key}\n")
        proxy = [sys.executable, "-I", str(folder / "proxy.py"), "--transport", "wstunnel", "--session", name,
                 "--sessions-file", str(session_map)]
        if identity:
            proxy += ["--identity", str(UUID(identity))]
        config.append(f"""Host {alias}
    HostName {alias}
    User acadev
    IdentityFile {folder}/{name}
    IdentitiesOnly yes
    IdentityAgent none
    ForwardAgent no
    ForwardX11 no
    ControlMaster no
    ControlPath none
    StrictHostKeyChecking yes
    UserKnownHostsFile {folder}/known_hosts
    GlobalKnownHostsFile /dev/null
    UpdateHostKeys no
    ProxyCommand {shlex.join(proxy)}
""")
    (folder / "config").write_text("".join(config))
    (folder / "known_hosts").write_text("".join(known))
    # This directory contains only the trusted, copied CLI and session files.
    (folder / "proxy.py").write_text(
        "import sys, pathlib\nsys.path.insert(0, str(pathlib.Path(__file__).parent))\n"
        "from aca_tunnel.cli import main\nraise SystemExit(main())\n")
    for name in aliases:
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name,
                        "-f", str(folder / name)], check=True)
    return aliases


def run(options):
    os.umask(0o077)
    folder = Path.cwd()
    os.environ["PATH"] = str(folder) + ":" + os.environ["PATH"]
    sessions, identity = options["sessions"], options["identity"]
    aliases = configure(folder, sessions, options["pins"], options["run_id"], identity)
    for name in aliases:
        print("CLIENT_KEY", (folder / (name + ".pub")).read_text().strip(), flush=True)
    # The two private servers each replace their bootstrap with wstunnel after this GET.
    for name in aliases:
        fetch(SimpleNamespace(identity=identity, **sessions[name]))
    time.sleep(3)
    run_checks(folder, aliases)


if __name__ == "__main__":
    run(json.loads(base64.b64decode(sys.argv[1])))
