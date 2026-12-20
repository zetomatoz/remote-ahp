"""One private .NET developer sandbox per named task on the acawss foundation."""

import argparse
from contextlib import contextmanager
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from uuid import UUID
import base64
import zlib

from mac_trial import Mac
from pair_trial import HERE, command, pack, prepare
from probe import check


def task_id(name):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,30}", name) or name in ("main", "head", "config"):
        raise argparse.ArgumentTypeError(
            "Use a lowercase branch name starting with a letter (31 characters max)"
        )
    return name


def save(path, state):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        json.dump(state, tmp, indent=2)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


@contextmanager
def locked(root):
    root.mkdir(exist_ok=True, parents=True, mode=0o700)
    check(
        not root.is_symlink() and root.stat().st_uid == os.getuid() and not root.stat().st_mode & 0o077,
        "State must be private and user owned",
    )
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def validate_assignment(rec, rows):
    check(len(rows) == 1, "Task missing or ambiguous, refusing to substitute another sandbox")
    row = rows[0]
    check(
        str(UUID(row["id"])) == rec["target"]["sandbox_id"]
        and row["labels"]["trial"] == rec["run"] + "-" + rec["name"],
        "Assignment changed",
    )
    return row["state"]


class Task(Mac):
    def __init__(self, root):
        self.root = root
        self.statefile = root / "tasks.json"
        lease = json.loads(self.statefile.read_text()) if self.statefile.exists() else None
        super().__init__(root, lease=lease)
        self.state = lease or {"scope": [self.sub, self.rg, self.group], "owner": self.run, "tasks": {}}
        self.tasks = self.state["tasks"]
        self.original_identity = dict(self.identity)
        check(re.fullmatch("[a-f0-9]{12}", self.state["owner"]), "Invalid owner")
        os.environ["ACAWSS_RUN"] = self.state["owner"]

    def select(self, name):
        rec = self.tasks[name]
        check(task_id(name) == rec["name"] and re.fullmatch("[a-f0-9]{12}", rec["run"]), "Wrong task")
        self.name, self.rec, self.run = name, rec, rec["run"]
        self.client_run = rec.get("client_run", self.run)
        check(re.fullmatch("[a-f0-9]{12}", self.client_run), "Wrong client ID")
        self.client = "acawss-pair-" + self.client_run
        self.folder = self.root / self.run
        self.vnet = rec.get("foundry")
        check(self.vnet is None or re.fullmatch("[a-z][a-z0-9]{2,40}", self.vnet), "Invalid account")
        self.sessions = {name: rec.get("target")}
        self.identity = dict(self.original_identity)
        if rec["principal"]:
            self.identity["principalId"] = str(UUID(rec["principal"]))

    def write(self, phase):
        self.rec["phase"] = phase
        save(self.statefile, self.state)
        print(self.name, phase, flush=True)

    def endpoint(self):
        print(command("bash", "endpoint.sh", "on", timeout=360), flush=True)
        nic = self.azure("network", "private-endpoint", "show", "-g", self.rg, "-n", "acawss-pe")[
            "networkInterfaces"
        ][0]["id"]
        self.ip = self.azure("network", "nic", "show", "--ids", nic)["ipConfigurations"][0][
            "privateIPAddress"
        ]
        check(ipaddress.ip_address(self.ip) in ipaddress.ip_network("10.203.1.0/27"), "Unexpected endpoint")

    def allocate(self, args):
        name = args.task
        if name in self.tasks:
            check(not getattr(args, "stage_only", False), "Staging requires a fresh assignment")
            self.select(name)
            check(
                self.rec["phase"] in ("ready", "stopped"),
                "Incomplete allocation. Inspect status and use down.",
            )
            check(
                self.rec["principal"] == args.principal and self.vnet == args.foundry,
                "Cannot change the identity, provider or network of a running task",
            )
            self.reconnect()
            return
        if len(self.tasks) >= 2:
            # Permit one manual D replay alongside the three retained experiment records.
            # A normal up must never reopen, reassign or evict any of those tasks.
            replay = (
                name == "tooluser-demo"
                and set(self.tasks) == {"mcp", "delegated", "tooluser"}
                and getattr(args, "stage_only", False)
                and args.temporary_aci
                and args.foundry
                and all(
                    r.get("foundry") == args.foundry and not r.get("principal") for r in self.tasks.values()
                )
            )
            check(
                getattr(args, "retain_stopped", False) and (len(self.tasks) == 2 or replay),
                "Two-task limit reached",
            )
            for old_name, rec in self.tasks.items():
                check(rec["phase"] in ("disconnected", "stopped"), "Prior session still connected")
                self.select(old_name)
                status = validate_assignment(rec, self.list(old_name))
                check(status.lower() in ("stopped", "suspended"), "Prior sandbox still running")
            check(
                all(r["state"].lower() in ("stopped", "suspended") for r in self.list()),
                "Need an idle group before retaining earlier tasks",
            )
        run = secrets.token_hex(6)
        self.tasks[name] = dict(
            name=name,
            run=run,
            principal=args.principal,
            foundry=args.foundry,
            expires=int(time.time()) + args.minutes * 60,
        )
        self.select(name)
        self.write("preparing")
        self.folder.mkdir(mode=0o700, exist_ok=False)
        prepare(self.folder)
        self.endpoint()
        self.write("provisioning")
        target, pin, base = self.provision(name)
        check(
            all(
                target["sandbox_id"] != other.get("target", {}).get("sandbox_id")
                and target["host"] != other.get("target", {}).get("host")
                for other in self.tasks.values()
            ),
            "Duplicate assignment",
        )
        self.rec.update(target=target, pin=pin, base=base, alias="aca-" + self.run + "-" + name)
        self.sessions[name] = target
        self.write("configured")
        command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", str(self.folder / name))
        self.configure()
        self.write("staged")
        if not args.stage_only:
            self.connect()

    def configure(self):
        r, folder, name = self.rec, self.folder, self.name
        alias = r["alias"]
        save(folder / "sessions.json", self.sessions)
        (folder / "known_hosts").write_text(f"{alias} {r['pin']}\n")
        if r["principal"]:
            proxy = (
                f"{sys.executable} -B -m aca_tunnel --transport wstunnel --session {name} --sessions-file {folder}/sessions.json"
            )
        else:
            save(
                folder / "target.json",
                dict(subscription=self.sub, rg=self.rg, run=self.client_run, region=self.region),
            )
            shutil.copyfile(HERE / "mac_proxy.py", folder / "mac_proxy.py")
            proxy = (
                f"{sys.executable} -IB {folder}/mac_proxy.py --session {name} --target {folder}/target.json"
            )
        (folder / "config").write_text(f"""Host {alias}
    HostName {alias}
    User acadev
    IdentityFile {folder}/{name}
    IdentityAgent none
    IdentitiesOnly yes
    ForwardAgent no
    ForwardX11 no
    StrictHostKeyChecking yes
    UserKnownHostsFile {folder}/known_hosts
    GlobalKnownHostsFile /dev/null
    UpdateHostKeys no
    ControlMaster no
    ControlPath none
    ConnectTimeout 45
    ProxyCommand {proxy}
""")

    def check_host(self):
        rec = self.rec
        check(rec["expires"] > time.time(), "Expired assignment, use down")
        state = validate_assignment(rec, self.list(self.name))
        if state.lower() in ("stopped", "suspended"):
            self.sandbox("resume", "--id", rec["target"]["sandbox_id"])
            state = validate_assignment(rec, self.list(self.name))
        check(state.lower() == "running", "Sandbox is not running")
        sid = rec["target"]["sandbox_id"]
        check(self.ingress(sid) == rec["target"]["host"], "Endpoint binding changed")
        pin = self.remote(sid, "cut -d ' ' -f1-2 /opt/acawss/server-key.pub")
        check(pin == rec["pin"], "SSH host pin changed")
        return sid

    def remove_client(self):
        if self.rec["principal"]:
            return
        for row in self.clients():
            check(row["tags"]["acawssRun"] == self.client_run, "Unexpected client owner")
            self.azure("container", "delete", "-g", self.rg, "-n", self.client, "--yes")
        check(not self.clients(), "Client is still present")

    def connect(self):
        sid = self.check_host()
        if self.vnet:
            from model import configure_model

            # On a new connection, re-establish the default tool first. Only replace
            # the exact disposable registration previously installed on this task.
            if version := self.rec.get("desktop_toolbox"):
                from desktop_toolbox import endpoint, switch

                switch(self, sid, endpoint(self.vnet, version), enable=False)
                del self.rec["desktop_toolbox"]
            configure_model(self, sid)
        self.start_transport(sid)

    def start_transport(self, sid):
        check(sid == self.rec["target"]["sandbox_id"], "Unexpected sandbox")
        self.write("connecting")
        if self.rec["principal"]:
            self.upload(sid, self.folder / (self.name + ".pub"), "client.pub")
            self.remote(
                sid,
                """set -e; chmod 644 /opt/acawss/client.pub
docker exec acawss-dotnet /usr/sbin/sshd -f /opt/acawss/dev-sshd_config -E /tmp/sshd.log
docker exec -d -u acaprobe acawss-dotnet /opt/acawss/wstunnel server --websocket-mask-frame --log-lvl WARN --restrict-config /opt/acawss/restrictions.yaml ws://0.0.0.0:8080""",
            )
        else:
            opts = dict(sessions=self.sessions, run_id=self.client_run, identity=self.identity["clientId"])
            check(not self.clients(), "Unexpected existing ACI")
            command(
                "az",
                "deployment",
                "group",
                "create",
                "--only-show-errors",
                "--subscription",
                self.sub,
                "-o",
                "none",
                "-g",
                self.rg,
                "-n",
                self.client,
                "--template-file",
                "pair-client.bicep",
                "--parameters",
                "location=" + self.region,
                "runId=" + self.client_run,
                "subnetId=" + self.network["probeSubnetId"],
                "userAssignedIdentityId=" + self.identity["id"],
                "options=" + base64.b64encode(pack(opts)).decode(),
                "source=" + base64.b64encode(zlib.compress(pack(self.payload()), 9)).decode(),
                timeout=660,
            )
            self.start(self.name)
            for _ in range(50):
                logs = self.logs()
                if "READY verified DNS and private policies" in logs:
                    break
                check("Traceback" not in logs, "Private client failed")
                time.sleep(4)
            else:
                raise RuntimeError("Timed out waiting for ACI")
        self.verify_ssh()
        self.write("ready")

    def verify_ssh(self):
        lines = command(
            "ssh",
            "-T",
            "-oBatchMode=yes",
            "-F",
            str(self.folder / "config"),
            self.rec["alias"],
            "cd /workspace && test -f /.dockerenv && test ! -S /var/run/docker.sock "
            "&& id -un && git branch --show-current && hostname",
            timeout=75,
        ).splitlines()
        check(len(lines) == 3 and lines[:2] == ["acadev", self.name], "Wrong checkout or account")
        check(self.rec.get("hostname", lines[2]) == lines[2], "Container changed")
        self.rec["hostname"] = lines[2]
        print("Verified", self.rec["alias"], self.folder / "config", flush=True)

    def reconnect(self):
        state = validate_assignment(self.rec, self.list(self.name))
        if state.lower() == "running" and self.rec["phase"] == "ready":
            self.check_host()
            self.verify_ssh()
            return
        check(
            state.lower() in ("stopped", "suspended")
            or (
                state.lower() == "running"
                and self.rec["phase"] in ("connecting", "disconnected")
                and not self.rec["principal"]
            ),
            "Unexpected lifecycle state",
        )
        self.remove_client()
        sid = self.check_host()
        if not self.rec["principal"]:
            # Never reuse an ACI deployment name after deletion. The keys, sandbox and alias stay fixed.
            self.rec["client_run"] = secrets.token_hex(6)
            self.select(self.name)
            self.write("connecting")
            self.configure()
        if state.lower() == "running":
            self.remote(sid, "docker restart acawss-dotnet")
        else:
            self.remote(sid, "docker start acawss-dotnet")
        self.connect()

    def agent(self):
        check(self.vnet and self.rec["phase"] == "ready", "Expected a ready keyless task")
        check(self.rec["expires"] > time.time(), "Lease expired")
        sid = self.check_host()
        for file in ("agent-check.cjs", "agent-check.sh"):
            self.upload(sid, HERE / file, file)
        self.remote(sid, "chmod 644 /opt/acawss/agent-check.cjs /opt/acawss/agent-check.sh")
        subprocess.run(
            [
                "ssh",
                "-T",
                "-oBatchMode=yes",
                "-F",
                str(self.folder / "config"),
                self.rec["alias"],
                "bash /opt/acawss/agent-check.sh " + self.vnet,
            ],
            check=True,
            stdin=subprocess.DEVNULL,
            timeout=185,
        )

    def disconnect(self):
        check(
            not self.rec["principal"] and self.rec["phase"] in ("ready", "disconnected"),
            "Expected a temporary Azure client task",
        )
        validate_assignment(self.rec, self.list(self.name))
        self.remove_client()
        self.write("disconnected")

    def stop(self):
        validate_assignment(self.rec, self.list(self.name))
        self.remove_client()
        self.sandbox("stop", "--id", self.rec["target"]["sandbox_id"])
        self.write("stopped")

    def down(self):
        self.remove_client()
        rows = self.list(self.name)
        check(len(rows) <= 1, "Multiple sandboxes match, refusing deletion")
        for row in rows:
            if "target" in self.rec:
                validate_assignment(self.rec, rows)
            check(row.get("labels", {}).get("trial") == self.run + "-" + self.name, "Unexpected owner")
            self.sandbox("delete", "--id", str(UUID(row["id"])), "--yes", "--wait-timeout", "90")
        check(not self.list(self.name), "Sandbox removal not confirmed")
        if len(self.tasks) == 1:
            check(not self.list(), "Foreign sandbox present, retaining endpoint")
            print(command("bash", "endpoint.sh", "off", timeout=300))
        if self.folder.exists():
            shutil.rmtree(self.folder)
        del self.tasks[self.name]
        if self.tasks:
            save(self.statefile, self.state)
        else:
            self.statefile.unlink()
        print("Removed task", self.name)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", type=Path, default=Path.home() / ".local/state/aca-tunnel")
    commands = parser.add_subparsers(dest="action", required=True)
    up = commands.add_parser("up")
    up.add_argument("task", type=task_id)
    up.add_argument(
        "--retain-stopped",
        action="store_true",
        help="Retain two idle tasks, or stage one D demo alongside the three stopped experiments",
    )
    up.add_argument("--minutes", type=int, default=60)
    up.add_argument("--stage-only", action="store_true", help="Stop before client deployment")
    up.add_argument("--foundry", help="Dedicated network connection, identity and private account name")
    client = up.add_mutually_exclusive_group(required=True)
    client.add_argument(
        "--principal", type=lambda value: str(UUID(value)), help="Direct private route, Entra object ID"
    )
    client.add_argument("--temporary-aci", action="store_true", help="Test only, public management hop")
    for action in ("connect", "resume", "disconnect", "stop", "down", "agent"):
        commands.add_parser(action).add_argument("task", type=task_id)
    tb = commands.add_parser("toolbox")
    tb.add_argument("task", type=task_id)
    tb.add_argument("version", help="create or a version number")
    desktop = commands.add_parser("desktop-toolbox", help="Use one private Toolbox in remote Copilot")
    desktop.add_argument("task", type=task_id)
    desktop.add_argument("version")
    desktop.add_argument("--off", action="store_true", help="Restore the local stamp and model-only policy")
    commands.add_parser("status")
    commands.add_parser("reap")
    args = parser.parse_args(argv)
    if args.action == "up" and args.foundry and not re.fullmatch("[a-z][a-z0-9]{2,40}", args.foundry):
        parser.error("Invalid dedicated Foundry account name")
    if args.action == "up" and not 15 <= args.minutes <= 90:
        parser.error("Choose a lease of 15 through 90 minutes")
    root = args.state_dir.absolute()
    check(
        re.fullmatch(r"[/a-zA-Z0-9._-]+", str(root))
        and ".." not in root.parts
        and re.fullmatch(r"[/a-zA-Z0-9._-]+", sys.executable),
        "Need simple absolute paths",
    )
    os.umask(0o077)
    os.chdir(HERE)

    def interrupt(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    with locked(root):
        if args.action != "up" and not (root / "tasks.json").exists():
            check(args.action in ("status", "down", "reap"), "No assignment")
            print("No tasks")
            return
        t = Task(root)
        if args.action == "up":
            new = args.task not in t.tasks
            try:
                t.allocate(args)
            except BaseException:
                if new and args.task in t.tasks and t.statefile.exists():
                    t.down()
                raise
        elif args.action in ("status", "reap"):
            for name in list(t.tasks):
                t.select(name)
                if args.action == "status":
                    rows = t.list(name)
                    print(
                        name,
                        t.rec["phase"],
                        rows[0]["state"] if len(rows) == 1 else "missing or ambiguous",
                        t.rec.get("alias", ""),
                        "lease seconds",
                        int(t.rec["expires"] - time.time()),
                    )
                elif t.rec["expires"] <= time.time():
                    t.down()
        else:
            if args.action == "down" and args.task not in t.tasks:
                return
            check(args.task in t.tasks, "No such task")
            t.select(args.task)
            if args.action == "agent":
                t.agent()
            elif args.action == "toolbox":
                from model import toolbox

                toolbox(t, args.version)
            elif args.action == "desktop-toolbox":
                from desktop_toolbox import set_toolbox

                set_toolbox(t, args.version, enable=not args.off)
            elif args.action == "connect":
                check(t.rec["phase"] == "staged", "Expected staged task")
                t.connect()
            elif args.action == "resume":
                t.reconnect()
            elif args.action == "disconnect":
                t.disconnect()
            elif args.action == "stop":
                t.stop()
            elif args.action == "down":
                t.down()


if __name__ == "__main__":
    main()
