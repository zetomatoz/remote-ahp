"""Disposable checks shared by workstation and ACI clients. No provisioning or sign-in."""

from concurrent.futures import ThreadPoolExecutor, wait
import json
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import tempfile
from uuid import UUID

from probe import check, private_target, upgrade

PEER = {"fix": "tests", "tests": "fix"}

# Scripts go over stdin. Neither the peer tag nor the script appears in the remote command line.
IDENTITY = r"""
[[ $(id -un) == acadev && $(id -u) != 0 && -f /.dockerenv && -w . ]]
[[ $(git branch --show-current) == "$name" ]]
[[ ! " $(id -Gn) " =~ [[:space:]](sudo|wheel|docker)[[:space:]] ]]
[[ ! -S /var/run/docker.sock && ! -S /run/user/$(id -u)/docker.sock ]]
[[ -z ${SSH_AUTH_SOCK:-}${GPG_AGENT_INFO:-}${DOCKER_HOST:-} ]]
if command -v sudo >/dev/null && sudo -n -l >/dev/null 2>&1; then exit 1; fi
hostname
git rev-parse HEAD:src/TunnelSample/Program.cs HEAD:scripts/check.sh
"""

BUILD = r"""
( set -C; printf '%s\n' "$tag" > ".$tag" )
bash scripts/check.sh local | grep -Fx 'PASS local' >/dev/null
( trap '' HUP; exec -a "$tag" sleep 300 ) </dev/null >/dev/null 2>&1 &
"""

# Examine argv[0] only. Match the disposable random tag again before sending a signal.
PROCESSES = r"""
found=0
for cmd in /proc/[0-9]*/cmdline; do
    IFS= read -r -d '' arg 2>/dev/null < "$cmd" || continue
    if [[ "$arg" == "$tag" ]]; then
        found=1
        pid=${cmd#/proc/}
        if [[ "$clean" == 1 ]]; then kill "${pid%/cmdline}"; fi
    elif [[ "$clean" == 0 && "$arg" == "$peer" ]]; then
        exit 1
    fi
done
if [[ "$clean" == 1 ]]; then
    if [[ -f .$tag && ! -L .$tag && $(cat ".$tag") == "$tag" ]]; then rm -- ".$tag"; fi
    [[ ! -e .$tag ]]
else
    [[ "$found" == 1 && $(cat ".$tag") == "$tag" && ! -e .$peer ]]
fi
"""


def _denials(entry):
    host, ip = entry["host"], entry["ip"]
    private_target(host, ip)
    context = ssl.create_default_context()
    for bearer in (None, "invalid-probe-token"):
        with socket.create_connection((ip, 443), timeout=20) as raw, \
                context.wrap_socket(raw, server_hostname=host) as sock, sock.makefile("rb") as stream:
            status, _ = upgrade(sock, stream, host, bearer, path="/v1/events")
            check(status in (401, 403), "Unauthorized WebSocket upgrade was not explicitly denied")


def run_checks(directory: Path, aliases: dict[str, str]) -> None:
    """Check two generated, pinned SSH aliases. Return on success or raise without logging remote output."""
    directory = directory.resolve()
    config = directory / "config"
    sessions = json.loads((directory / "sessions.json").read_text())
    check(set(aliases) == set(sessions) == set(PEER), "Expected fix and tests")
    check(len(set(aliases.values())) == 2, "Expected different aliases")
    check(all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", a) for a in aliases.values()), "Invalid aliases")
    check(len({UUID(e["sandbox_id"]) for e in sessions.values()}) == 2 and
          len({e["host"] for e in sessions.values()}) == 2, "Expected two independent targets")
    nonce = secrets.token_hex(16)

    def ssh(name, phase, cfg=config):
        other = PEER[name]
        args = ["ssh", "-F", str(cfg), "-T", "-a", "-x", "-S", "none", "-o", "BatchMode=yes",
                "-o", "StrictHostKeyChecking=yes", "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none",
                "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=30"]
        if phase == "wrong":
            args += ["-i", str(directory / other)]
        script = f"""set -euo pipefail
cd /workspace
name={name} tag=aca-{nonce}-{name} peer=aca-{nonce}-{other} clean={int(phase == 'cleanup')}
"""
        if phase != "cleanup":
            script += IDENTITY
        script += BUILD if phase == "build" else PROCESSES
        try:
            result = subprocess.run(args + [aliases[name], "true" if phase == "wrong" else "bash -se"],
                                    input=b'' if phase == 'wrong' else script.encode(),
                                    capture_output=True, timeout=180)
        except (OSError, subprocess.TimeoutExpired):
            raise RuntimeError(f"{name}: SSH {phase} unavailable or timed out") from None
        if phase == "wrong":
            check(result.returncode == 255 and b"Permission denied (publickey)" in result.stderr,
                  f"{name}: swapped key denial unverified")
        else:
            check(result.returncode == 0, f"{name}: {phase} failed")
        return result.stdout.splitlines()

    with ThreadPoolExecutor(max_workers=2) as pool:
        def both(phase, cfg=config):
            jobs = [pool.submit(ssh, name, phase, cfg) for name in PEER]
            wait(jobs)  # Cleanup must not race the other build if one side fails.
            return [job.result() for job in jobs]

        list(pool.map(_denials, sessions.values()))
        with tempfile.NamedTemporaryFile(mode="w", dir=directory) as isolated:
            isolated.write(re.sub(r"(?im)^\s*IdentityFile[\s=].*$", "", config.read_text()))
            isolated.flush()
            both("wrong", isolated.name)
        print("PASS both ingress denials and swapped SSH keys", flush=True)
        try:
            a, b = both("build")
            check(len(a) == len(b) == 3 and a[0] != b[0] and a[1:] == b[1:],
                  "Expected distinct containers with matching sample sources")
            check(both("reconnect") == [a, b], "Container or source changed across connections")
        finally:
            both("cleanup")
    print("PASS concurrent .NET builds, independent edits and processes, reconnect and cleanup", flush=True)
