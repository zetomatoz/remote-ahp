"""Opt-in AHP and Foundry integration run on the existing private acawss test foundation."""

import argparse
import base64
from importlib.metadata import distribution
import ipaddress
import json
import lzma
import os
from pathlib import Path
import re
import secrets
import signal
import tempfile
import time
from uuid import UUID

import websockets

from desktop_toolbox import services_ip
from model import apply, policy
from pair_trial import HERE, Trial, command, pack
from probe import check

FIXTURE = HERE / "ahp"


def bundle():
    """Send reviewed sources with the client. No package index access from the VNet."""
    package = HERE.parents[1] / "aca_tunnel"
    lib = Path(websockets.__file__).parent
    sources = {
        "aca_tunnel/" + name: (package / name).read_text()
        for name in (
            "__init__.py",
            "__main__.py",
            "cli.py",
            "sessions.py",
            "ingress.py",
            "agent_host.py",
            "providers/__init__.py",
            "providers/ahp.py",
            "providers/wstunnel.py",
        )
    }
    for path in lib.rglob("*.py"):
        if path.relative_to(lib).parts[0] not in {"legacy", "sync"}:
            sources[path.relative_to(lib.parent).as_posix()] = path.read_text()
    sources["websockets/LICENSE"] = distribution("websockets").read_text("licenses/LICENSE")
    sources["probe.py"] = (HERE / "probe.py").read_text()
    for name in ("client.py", "desktop.py"):
        sources[name] = (FIXTURE / name).read_text()
    encoded = base64.b64encode(lzma.compress(pack(sources))).decode()
    return [encoded[i : i + 8000] for i in range(0, len(encoded), 8000)]


class AgentTrial(Trial):
    def __init__(self, folder):
        scope = [str(UUID(os.environ["SUBSCRIPTION"])), os.environ["RG"], os.environ["GROUP"]]
        self.sid = None
        super().__init__(folder, lease={"scope": scope})
        self.account = os.environ["FOUNDRY"]
        check(re.fullmatch(r"[a-z][a-z0-9]{2,40}", self.account), "Unexpected Foundry name")
        check(self.region == "eastus2" and not self.clients() and not self.list("ahp"), "Check trial scope")
        self.deployment = "ahp-" + self.run
        self.key = secrets.token_hex(32)

    def nic(self, name):
        pe = self.azure("network", "private-endpoint", "show", "-g", self.rg, "-n", name)
        check(
            any(
                x["privateLinkServiceConnectionState"]["status"] == "Approved"
                for x in pe["privateLinkServiceConnections"]
            ),
            "Unapproved endpoint",
        )
        return self.azure("network", "nic", "show", "--ids", pe["networkInterfaces"][0]["id"])

    def prepare_host(self):
        account = self.azure("cognitiveservices", "account", "show", "-g", self.rg, "-n", self.account)
        identity = self.azure("identity", "show", "-g", self.rg, "-n", self.account)
        check(
            account["properties"]["publicNetworkAccess"] == "Disabled"
            and account["properties"]["disableLocalAuth"] is True
            and account["tags"]["acaTaskTrial"] == identity["tags"]["acaTaskTrial"] == self.account,
            "Need a private, dedicated keyless trial account",
        )
        ip = self.nic("acawss-pe")["ipConfigurations"][0]["privateIPAddress"]
        model_ip = ipaddress.IPv4Address(services_ip(self.nic(self.account), self.account))
        check(model_ip.is_private and ipaddress.IPv4Address(ip).is_private, "Expected private IPs")
        manifest = self.folder / "ahp.yaml"
        manifest.write_text(
            (FIXTURE / "sandbox.yaml").read_text()
            + f'\nlabels:\n  trial: "{self.run}-ahp"\ncustomerVnetConnectionName: "{self.account}"\n'
        )
        self.attempted.add("ahp")
        self.sandbox("apply", "--file", str(manifest))
        (row,) = self.list("ahp")
        check(row["labels"]["trial"] == self.run + "-ahp", "Sandbox label mismatch")
        sid = str(UUID(row["id"]))
        self.sid = sid
        self.remote(sid, "mkdir -m 700 /opt/acawss")
        self.sandbox(
            "egress",
            "set",
            "--id",
            sid,
            "--default",
            "Deny",
            "--rule",
            "mcr.microsoft.com:Allow",
            "--rule",
            "*.data.mcr.microsoft.com:Allow",
            "--rule",
            "update.code.visualstudio.com:Allow",
            "--rule",
            "vscode.download.prss.microsoft.com:Allow",
            "--rule",
            "api.nuget.org:Allow",
        )
        key = self.folder / "host.key"
        key.write_text(self.key)
        for file in [
            HERE / "stage-code.sh",
            key,
            *(FIXTURE / name for name in ("setup.sh", "start.sh", "AccessTests.cs", "Sample.csproj")),
        ]:
            self.upload(sid, file, file.name)
        print("Building the isolated .NET fixture and staging VS Code", flush=True)
        self.remote(
            sid,
            "cd /opt/acawss && (nohup bash -c 'bash setup.sh; echo $? >status' "
            ">setup.log 2>&1 </dev/null & echo started)",
        )
        for _ in range(75):
            status = self.remote(sid, "cd /opt/acawss; cat status 2>/dev/null || echo waiting")
            if status != "waiting":
                break
            time.sleep(4)
        if status != "0":
            # Suppress package manager response bodies and download URLs.
            print("Review the allowed MCR, NuGet and VS Code download hosts.")
            raise RuntimeError("fixture setup failed")
        apply(self, sid, policy(self.account, identity["id"], True))
        dns = self.remote(
            sid, "docker exec acawss-dotnet getent ahostsv4 " + self.account + ".services.ai.azure.com"
        )
        check({line.split()[0] for line in dns.splitlines()} == {str(model_ip)}, "Foundry DNS mismatch")
        check(self.remote(sid, "cd /opt/acawss && bash start.sh") == "Agent Host ready", "agent startup")
        host = self.ingress(sid, create=True)
        print("PASS private ingress configuration and Foundry DNS", flush=True)
        return dict(host=host, ip=ip, sandbox_id=sid)

    def execute(self, desktop):
        sources = bundle()
        dest = self.prepare_host()
        options = dict(target=dest, account=self.account, identity=self.identity["clientId"], desktop=desktop)
        params = dict(
            location=self.region,
            runId=self.run,
            subnetId=self.network["probeSubnetId"],
            userAssignedIdentityId=self.identity["id"],
            bundle=sources,
            connectionKey=self.key,
            options=base64.b64encode(pack(options)).decode(),
        )
        file = self.folder / "params.json"
        file.write_text(json.dumps({"parameters": {k: {"value": v} for k, v in params.items()}}))
        self.creating = True
        print("Starting a temporary VNet client", flush=True)
        command(
            "az",
            "deployment",
            "group",
            "create",
            "--subscription",
            self.sub,
            "-g",
            self.rg,
            "-n",
            self.deployment,
            "--template-file",
            str(FIXTURE / "client.bicep"),
            "--parameters",
            "@" + str(file),
            "--only-show-errors",
            "-o",
            "none",
            timeout=480,
        )
        for _ in range(70):
            group = self.azure("container", "show", "-g", self.rg, "-n", self.client)
            check(group["tags"]["acawssRun"] == self.run, "wrong client")
            state = group["containers"][0]["instanceView"]["currentState"]
            if state["state"] == "Terminated":
                break
            if desktop and "READY desktop" in self.logs():
                from ahp_desktop import serve_desktop

                serve_desktop(self)
                return
            time.sleep(4)
        log = self.logs()
        for line in log.splitlines():
            if line.startswith(("PASS ", "FAIL ", "Upgrade status ", "aca-tunnel:")):
                print(line, flush=True)
        check(state.get("exitCode") == 0 and "PASS one approval" in log, "Incomplete AHP turn")
        decisions = json.loads(self.sandbox("egress", "decisions", "--id", dest["sandbox_id"], "-o", "json"))
        posts = [
            x
            for x in decisions["networkEgress"]["allowed"]
            if x["host"] == self.account + ".services.ai.azure.com"
            and x["method"] == "POST"
            and x["path"] == "/openai/v1/responses"
            and x["scheme"] == "https"
        ]
        check(len(posts) >= 2, "Expected Foundry traffic before and after the tool")
        print("PASS Foundry Responses POSTs", len(posts))

    def list(self, name=None):
        rows = super().list(name)
        check(len(rows) <= 1, "Refusing ambiguous trial assignments")
        if rows and self.sid:
            check(rows[0]["id"] == self.sid, "Sandbox assignment changed")
        return rows

    def cleanup(self):
        try:
            super().cleanup()
        finally:
            if self.creating:
                rows = self.azure(
                    "deployment",
                    "group",
                    "list",
                    "-g",
                    self.rg,
                    "--query",
                    f"[?name=='{self.deployment}'].name",
                )
                if rows:
                    name = self.azure(
                        "deployment",
                        "group",
                        "show",
                        "-g",
                        self.rg,
                        "-n",
                        self.deployment,
                        "--query",
                        "properties.parameters.runId.value",
                    )
                    check(name == self.run, "unexpected deployment owner")
                    self.azure("deployment", "group", "delete", "-g", self.rg, "-n", self.deployment)
                    check(
                        not self.azure(
                            "deployment",
                            "group",
                            "list",
                            "-g",
                            self.rg,
                            "--query",
                            f"[?name=='{self.deployment}'].name",
                        ),
                        "Deployment still present",
                    )


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--run", action="store_true", required=True, help="create disposable billable resources"
    )
    parser.add_argument(
        "--desktop", action="store_true", help="use public ACI management for interactive VS Code"
    )
    args = parser.parse_args()
    os.chdir(HERE)
    os.umask(0o077)

    def stop(*_):
        raise SystemExit("Interrupted")

    with tempfile.TemporaryDirectory() as folder:
        trial = AgentTrial(Path(folder))
        for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGALRM):
            signal.signal(sig, stop)
        signal.alarm(1800)
        try:
            trial.execute(args.desktop)
        finally:
            signal.alarm(0)
            trial.cleanup()


if __name__ == "__main__":
    main()
