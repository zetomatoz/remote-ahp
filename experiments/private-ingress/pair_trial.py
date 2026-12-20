"""Two independent, temporary developer sandboxes. Run only on the dedicated acawss foundation."""
from concurrent.futures import ThreadPoolExecutor
import base64
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
from uuid import UUID
import zlib

from probe import check
from ssh_client import SHA

HERE = Path(__file__).resolve().parent
NAMES = ("fix", "tests")
RELEASE = "https://github.com/erebe/wstunnel/releases/download/v11.1.0/wstunnel_11.1.0_linux_amd64.tar.gz"


def command(*args, timeout=150):
    try:
        result = subprocess.run(args, stdout=subprocess.PIPE, text=True, timeout=timeout,
                                stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        # Azure deployments can include a compressed client in the arguments.
        raise RuntimeError(f"{Path(args[0]).name} {args[1]} timed out after {timeout}s") from None
    if result.returncode:
        raise RuntimeError(f"{Path(args[0]).name} {args[1]} failed ({result.returncode})")
    return result.stdout.strip()


def pack(data):
    return json.dumps(data, separators=(",", ":")).encode()


def sources():
    package = HERE.parents[1] / "aca_tunnel"
    return {**{name: (HERE / name).read_text() for name in
               ["pair_client.py", "pair_checks.py", "probe.py", "ssh_client.py"]},
            **{"aca_tunnel/" + name: (package / name).read_text() for name in
               ["__init__.py", "cli.py", "sessions.py", "ingress.py", "providers/__init__.py", "providers/wstunnel.py"]}}


def prepare(folder):
    command("aca", "sandbox", "validate", "--file", "ssh-sandbox.yaml")
    command("curl", "-qfsSL", "--proto", "=https", "--proto-redir", "=https", "--retry", "2",
            RELEASE, "-o", str(folder / "wstunnel.tar.gz"))
    check(hashlib.sha256((folder / "wstunnel.tar.gz").read_bytes()).hexdigest() == SHA, "Unexpected archive")
    with tarfile.open(folder / "setup.tgz", "w:gz") as bundle:
        for name in ["bootstrap.py", "dev-child.sh", "dev-sshd_config", "prepare-container.sh",
                     "restrictions.yaml", "sample/.devcontainer/devcontainer.json", "sample/NuGet.Config",
                     "sample/TunnelSample.slnx", "sample/scripts/check.sh",
                     "sample/src/TunnelSample/TunnelSample.csproj", "sample/src/TunnelSample/Program.cs"]:
            check((HERE / name).resolve() == HERE / name and (HERE / name).is_file(), "Unexpected file")
            bundle.add(HERE / name, arcname=name)


class Trial:
    def __init__(self, folder, *, lease=None):
        self.folder = folder
        self.rg = os.environ["RG"]
        self.sub = str(UUID(os.environ["SUBSCRIPTION"]))
        check(command("az", "account", "show", "--query", "id", "-o", "tsv") == self.sub, "Wrong subscription")
        self.run = secrets.token_hex(6)
        self.client = "acawss-pair-" + self.run
        self.network = self.outputs("acawss-network")
        self.group = self.network["sandboxGroup"]
        check(re.fullmatch("acawss-sg-[a-z0-9]{13}", self.group)
              and self.group == self.outputs("acawss-sandbox")["sandboxGroup"], "Unexpected group")
        group = self.azure("resource", "show", "-g", self.rg, "-n", self.group, "--resource-type",
                           "Microsoft.App/sandboxGroups", "--api-version", "2026-07-01")
        check(group["properties"]["environmentId"].lower() == self.network["environmentId"].lower()
              and group["properties"]["publicNetworkAccess"] == "Disabled", "Group must be private")
        self.region = group["location"]
        self.identity = self.azure("identity", "show", "-g", self.rg, "-n", "acawss-probe")
        expected = self.outputs("acawss-probe-id")
        check(all(self.identity[k] == expected[k] for k in ("clientId", "principalId"))
              and self.identity["id"].lower() == expected["identityId"].lower(), "Wrong identity")
        if lease is None:
            check(not self.clients() and self.list() == [], "Trial requires idle foundation")
            check(not any(p["name"].lower() == "acawss-pe" for p in self.azure(
                "network", "private-endpoint", "list", "-g", self.rg)), "Endpoint already in use")
        else:
            check(lease["scope"] == [self.sub, self.rg, self.group], "Different subscription or sandbox group")
        self.opening = self.creating = False
        self.attempted = set()
        print("Private trial", self.run, flush=True)

    def azure(self, *args):
        return json.loads(command("az", *args, "--subscription", self.sub, "--only-show-errors",
                                  "-o", "json", timeout=300) or "null")

    def outputs(self, name):
        fields = self.azure("deployment", "group", "show", "-g", self.rg, "-n", name)["properties"]["outputs"]
        return {k: v["value"] for k, v in fields.items()}

    def clients(self):
        return [c for c in self.azure("container", "list", "-g", self.rg)
                if c["name"].lower() == self.client]

    def sandbox(self, *args):
        return command("aca", "-s", self.sub, "-g", self.rg, "--region", self.region,
                       "--sandbox-group", self.group, "sandbox", *args)

    def list(self, name=None):
        selector = ["--selector", f"trial={self.run}-{name}"] if name else []
        return json.loads(self.sandbox("list", *selector, "-o", "json"))

    def remote(self, sid, cmd):
        return self.sandbox("exec", "--id", sid, "-c", cmd)

    def upload(self, sid, file, target):
        self.sandbox("fs", "write", "--id", sid, "--path", "/opt/acawss/" + target, "--file", str(file))

    def ingress(self, sid, create=False):
        return command(sys.executable, "-B", "ingress.py", "--subscription", self.sub, "--rg", self.rg,
                       "--group", self.group, "--sandbox", sid, "--endpoint", "acawss-pe",
                       "--principal", self.identity["principalId"], *(["--add"] if create else []))

    def provision(self, name):
        manifest = self.folder / (name + ".yaml")
        manifest.write_text(Path("ssh-sandbox.yaml").read_text() + f'\nlabels:\n  trial: "{self.run}-{name}"\n')
        connection = getattr(self, "vnet", None)
        if connection:
            check(re.fullmatch("[a-z][a-z0-9-]{2,40}", connection), "Unexpected network name")
            with manifest.open("a") as spec:
                spec.write(f'customerVnetConnectionName: "{connection}"\n')
        self.attempted.add(name)
        self.sandbox("apply", "--file", str(manifest))
        rows = self.list(name)
        check(len(rows) == 1, "Expected one new sandbox")
        sid = str(UUID(rows[0]["id"]))
        print("Created", name, "sandbox", sid[:8], flush=True)
        self.remote(sid, "mkdir -p /opt/acawss")
        for file in ("setup.tgz", "wstunnel.tar.gz"):
            self.upload(sid, self.folder / file, file)
        pin = self.remote(sid, f"""set -eu; cd /opt/acawss
echo '{SHA}  wstunnel.tar.gz' | sha256sum -c - >/dev/null
tar -xzf wstunnel.tar.gz wstunnel
tar -xzf setup.tgz
chmod -R a+rX sample
chmod 644 wstunnel.tar.gz bootstrap.py
ssh-keygen -q -t ed25519 -N '' -f server-key
cut -d ' ' -f1-2 server-key.pub""")
        check(re.fullmatch(r"ssh-ed25519 [a-zA-Z0-9+/]{68}", pin), "No host key")
        host = self.ingress(sid, True)
        self.sandbox("egress", "set", "--id", sid, "--default", "Deny", "--rule", "archive.ubuntu.com:Allow",
                     "--rule", "mcr.microsoft.com:Allow", "--rule", "*.data.mcr.microsoft.com:Allow")
        time.sleep(4)
        self.remote(sid, f"cd /opt/acawss; nohup bash dev-child.sh {name} >/tmp/dev.log 2>&1 </dev/null & echo starting")
        for _ in range(95):
            result = self.remote(sid, "cat /opt/acawss/.launching/status 2>/dev/null || echo pending")
            if result != "pending":
                break
            time.sleep(4)
        if result != "0":
            print(name, self.remote(sid, "tail -12 /tmp/dev.log")[-800:], flush=True)
            raise RuntimeError("Developer child preparation failed")
        self.sandbox("egress", "set", "--id", sid, "--default", "Deny")
        base = self.remote(sid, "docker exec -u acadev -w /workspace acawss-dotnet git rev-parse HEAD")
        check(re.fullmatch("[0-9a-f]{40}", base), "Missing sample base")
        print("Prepared", name, "at", base[:8], flush=True)
        return {"sandbox_id": sid, "host": host, "ip": self.ip}, pin, base

    def start(self, name):
        target = self.sessions[name]
        sid = target["sandbox_id"]
        check(self.ingress(sid) == target["host"], "Ingress binding changed")
        self.upload(sid, self.folder / (name + ".pub"), "client.pub")
        self.remote(sid, """set -eu
chmod 644 /opt/acawss/client.pub
docker exec acawss-dotnet /usr/sbin/sshd -f /opt/acawss/dev-sshd_config -E /tmp/sshd.log
docker exec -d -u acaprobe acawss-dotnet bash -c 'exec python3 /opt/acawss/bootstrap.py >/tmp/acawss.log 2>&1'""")

    def logs(self):
        return command("az", "container", "logs", "--subscription", self.sub, "-g", self.rg,
                       "-n", self.client, "--container-name", "probe", "--only-show-errors")

    def payload(self):
        return sources()

    def execute(self):
        os.environ["ACAWSS_RUN"] = self.run
        self.opening = True
        print(command("bash", "endpoint.sh", "on", timeout=360), flush=True)
        nic = self.azure("network", "private-endpoint", "show", "-g", self.rg, "-n",
                         "acawss-pe")["networkInterfaces"][0]["id"]
        self.ip = self.azure("network", "nic", "show", "--ids", nic)["ipConfigurations"][0]["privateIPAddress"]
        check(ipaddress.ip_address(self.ip) in ipaddress.ip_network("10.203.1.0/27"), "Unexpected endpoint IP")
        with ThreadPoolExecutor(2) as pool:
            (a, ka, ba), (b, kb, bb) = pool.map(self.provision, NAMES)
            check(a["host"] != b["host"] and a["sandbox_id"] != b["sandbox_id"] and ka != kb and ba == bb,
                  "Expected distinct hosts, pins and sandbox IDs with identical sample base")
            self.sessions = {"fix": a, "tests": b}
            options = dict(sessions=self.sessions, pins=dict(fix=ka, tests=kb), run_id=self.run,
                           identity=self.identity["clientId"])
            self.creating = True
            print("Starting private client for two assignments", flush=True)
            self.azure("deployment", "group", "create", "-g", self.rg, "-n", self.client, "--template-file",
                       "pair-client.bicep", "--parameters", "location=" + self.region, "runId=" + self.run,
                       "subnetId=" + self.network["probeSubnetId"], "userAssignedIdentityId=" + self.identity["id"],
                       "options=" + base64.b64encode(pack(options)).decode(),
                       "source=" + base64.b64encode(zlib.compress(pack(self.payload()), 9)).decode())
            self.validate(pool, options)

    def validate(self, pool, options):
        for _ in range(30):
            log = self.logs()
            keys = re.findall(r"(?m)^CLIENT_KEY ssh-ed25519 ([a-zA-Z0-9+/]{68}) (fix|tests)\s*$", log)
            if len(keys) == 2 or "Traceback" in log:
                break
            time.sleep(3)
        check(len(keys) == 2 and keys[0][0] != keys[1][0] and {k[1] for k in keys} == set(NAMES),
              "No distinct public keys from private client")
        for key, name in keys:
            (self.folder / (name + ".pub")).write_text(f"ssh-ed25519 {key} {name}\n")
        list(pool.map(self.start, NAMES))
        print("Verified both Entra policies and started both private services", flush=True)
        for _ in range(90):
            state = self.azure("container", "show", "-g", self.rg, "-n", self.client)["containers"][0][
                "instanceView"]["currentState"]
            if state["state"] == "Terminated":
                break
            time.sleep(4)
        log = self.logs()
        for line in log.splitlines():
            if line.startswith(("PASS ", "Upgrade status ", "RuntimeError:", "TimeoutError:")):
                print(line, flush=True)
        check(state.get("exitCode") == 0 and "PASS concurrent .NET builds" in log, "Client check failed")

    def cleanup(self):
        errors = []
        def attempt(action, what):
            try:
                action()
            except Exception as error:
                print("Inspect", what, self.run, type(error).__name__, flush=True)
                errors.append(what)

        def delete_client():
            for item in self.clients():
                check(item["tags"]["acawssRun"] == self.run, "Unexpected owner")
                self.azure("container", "delete", "-g", self.rg, "-n", self.client, "--yes")
            check(not self.clients(), "Client still present")

        def delete_sandbox(name):
            for row in self.list(name):
                check(row.get("labels", {}).get("trial") == f"{self.run}-{name}", "Unexpected sandbox owner")
                self.sandbox("delete", "--id", str(UUID(row["id"])), "--yes", "--wait-timeout", "90")
            check(not self.list(name), "Sandbox still present")

        if self.creating:
            attempt(delete_client, self.client)
        for name in self.attempted:
            attempt(lambda: delete_sandbox(name), name)
        if self.opening:
            attempt(lambda: print(command("bash", "endpoint.sh", "off", timeout=300), flush=True), "acawss-pe")
        check(not errors, "Check this trial's tagged resources")
        print("Cleanup verified for trial resources", self.run, flush=True)


def main():
    os.chdir(HERE)
    os.umask(0o077)
    check(sys.argv[1:] == ["--run"], "Read PAIR.md and use --run for a billable trial")
    with tempfile.TemporaryDirectory() as td:
        trial = Trial(Path(td))
        prepare(Path(td))
        def stop(*args):
            raise SystemExit("Interrupted")
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
            signal.signal(sig, stop)
        signal.alarm(1800)
        try:
            trial.execute()
        finally:
            signal.alarm(0)
            trial.cleanup()


if __name__ == "__main__":
    main()
