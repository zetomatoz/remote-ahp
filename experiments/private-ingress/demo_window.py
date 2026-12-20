"""Open a disposable, signed-out Agents window for a staged Experiment D demo on macOS."""

import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time

from mac_proxy import require
from mac_trial import ssh_include
from trial_profile import create


def verify_config(config, folder):
    lines = set(config.splitlines())
    require({"stricthostkeychecking true", "forwardagent no", "user acadev"} <= lines)
    require(f"identityfile {folder}/tooluser-demo" in lines)
    require(f"userknownhostsfile {folder}/known_hosts" in lines)
    require(any(x.startswith("proxycommand ") and str(folder / "mac_proxy.py") in x for x in lines))


def open_window():
    os.umask(0o077)
    root = Path(os.environ["TRIALDIR"])
    evidence = Path(os.environ["TRACKDIR"])
    for directory in (root, evidence):
        require(directory.is_absolute() and directory.resolve() == directory)
        require(directory.stat().st_uid == os.getuid() and not directory.stat().st_mode & 0o077)
    state = json.loads((root / "tasks.json").read_text())
    r = state["tasks"]["tooluser-demo"]
    require(r["phase"] == "ready" and not r["principal"] and r["expires"] > time.time() + 600)
    require(r["foundry"] == os.environ["FOUNDRY"] and r["name"] == "tooluser-demo")
    require((evidence / "discovered").read_text() == r["target"]["sandbox_id"])
    require(not (evidence / "pending-bundle").exists())
    require(re.fullmatch("[0-9a-f]{12}", r["run"]))
    alias = "aca-" + r["run"] + "-tooluser-demo"
    require(r["alias"] == alias)
    folder = root / r["run"]
    require(folder.resolve() == folder and re.fullmatch(r"[/a-zA-Z0-9._-]+", str(folder)))
    code = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
    profile = evidence / "profile"
    create(profile, r["foundry"])
    extensions = evidence / "extensions"
    extensions.mkdir(mode=0o700)
    original = (Path.home() / ".ssh/config").read_bytes()
    with ssh_include(folder):
        config = subprocess.check_output(
            ["ssh", "-G", alias], stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True
        )
        verify_config(config, folder)
        subprocess.run(
            [
                code,
                "--agents",
                "--new-window",
                "--user-data-dir",
                str(profile),
                "--extensions-dir",
                str(extensions),
            ],
            check=True,
            timeout=35,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        print("Use the signed-out window only. Start the grant before selecting", alias)
        print("Temporary Azure client:", "acawss-pair-" + r["run"])
        input(
            "After ending the grant and quitting the isolated window, press Return to remove the SSH Include. "
        )
    require((Path.home() / ".ssh/config").read_bytes() == original)


if __name__ == "__main__":

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    open_window()
