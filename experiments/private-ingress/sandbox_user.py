"""One dedicated, ingress-free sandbox on the existing private test foundation."""

import json
import ipaddress
import os
from pathlib import Path
import re
import subprocess
import time
from uuid import UUID

from attribution import verify
from desktop_toolbox import services_ip
from mac_proxy import azure, require
from model import PATH

HERE = Path(__file__).resolve().parent


def policy(host):
    return {
        "defaultAction": "Deny",
        "trafficInspection": "Full",
        "rules": [{"match": {"host": host, "path": PATH, "methods": ["POST"]}, "action": {"type": "Allow"}}],
    }


class Sandbox:
    def __init__(self):
        self.dir = Path(os.environ["TRACKDIR"])
        require(
            self.dir.is_absolute()
            and self.dir.stat().st_uid == os.getuid()
            and not self.dir.stat().st_mode & 0o077
        )
        self.sid = str(UUID((self.dir / "sid").read_text().strip()))
        self.label = (self.dir / "label").read_text().strip()
        require(re.fullmatch("user-[a-f0-9]{16}", self.label))
        self.sub = str(UUID(os.environ["SUBSCRIPTION"]))
        self.rg = os.environ["RG"]
        self.group = os.environ["SG"]
        self.name = os.environ["FOUNDRY"]
        verify(self.sub, self.rg, self.name)
        require(
            os.environ["FID"].lower()
            == f"/subscriptions/{self.sub}/resourceGroups/{self.rg}/providers/Microsoft.CognitiveServices/accounts/{self.name}".lower()
        )
        pe = azure(
            "network", "private-endpoint", "show", "-g", self.rg, "-n", self.name, "--subscription", self.sub
        )
        nic = azure("network", "nic", "show", "--ids", pe["networkInterfaces"][0]["id"])
        self.ip = services_ip(nic, self.name)
        require(ipaddress.ip_address(self.ip) in ipaddress.ip_network("10.203.1.0/27"))
        self.host = self.name + ".services.ai.azure.com"
        self.binding()

    def cli(self, *args, data=None, timeout=70):
        cmd = [
            "aca",
            "-s",
            self.sub,
            "-g",
            self.rg,
            "--region",
            "eastus2",
            "--sandbox-group",
            self.group,
            *args,
        ]
        result = subprocess.run(
            cmd, input=data or b"", stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout
        )
        if result.returncode:
            raise RuntimeError("Failed ACA operation " + " ".join(args[:2]))
        return result.stdout.decode().strip()

    def binding(self):
        rows = json.loads(self.cli("sandbox", "list", "--selector", "trial=" + self.label, "-o", "json"))
        require(len(rows) == 1)
        s = rows[0]
        require(s["id"] == self.sid and s["state"].lower() == "running" and not s.get("ports"))
        require(self.name in (s.get("customerVnetConnectionName"), s.get("vnetConnectionName")))
        require(not s.get("credentialRefs") and not s.get("connections") and not s.get("volumes"))
        require(s["egressPolicy"]["defaultAction"] == "Deny")
        return s["egressPolicy"]

    def apply(self, rules):
        path = self.dir / "egress.json"
        path.write_text(json.dumps(rules))
        self.cli("sandbox", "egress", "apply", "--id", self.sid, "--file", str(path))
        time.sleep(5)

    def call(self, auth, sample):
        command = (
            f"python3 -IB - {self.host} {self.ip} {int(sample)} <<'REMOTE'\n"
            + (HERE / "sandbox_inference.py").read_text()
            + "\nREMOTE"
        )
        raw = self.cli("sandbox", "exec", "--id", self.sid, "-c", command)
        row = json.loads(raw)
        require(row["private_peer"] and row["tls"] in ("TLSv1.2", "TLSv1.3"))
        require(row["ids"] and all(str(UUID(value)) == value.lower() for value in row["ids"].values()))
        row["auth"] = auth
        with (self.dir / "responses.jsonl").open("a") as out:
            print(json.dumps(row), file=out)
        print(
            "Sandbox",
            row["time"],
            row["tls"],
            "private endpoint",
            auth,
            row["status"],
            "input",
            row.get("input"),
            "output",
            row.get("output"),
            flush=True,
        )
        if auth == "user":
            require(
                row["status"] == 200 and row.get("completed") and row["input"] + row["output"] == row["total"]
            )
        else:
            require(row["status"] in (401, 403))
        return row


def transform(host, bundle):
    require(re.fullmatch(r"trial-[0-9a-f]{24}", bundle))
    cfg = policy(host)
    ref = {"secretId": bundle, "secretKey": "INFERENCE", "format": "Bearer {value}"}
    cfg["rules"][0]["action"] = {
        "type": "Transform",
        "headers": [
            {"operation": "Remove", "name": "api-key"},
            {"operation": "Set", "name": "Authorization", "valueRef": {"secretRef": ref}},
        ],
    }
    return cfg


def has_bundle(s, name):
    records = json.loads(s.cli("sandboxgroup", "secret", "list", "-o", "json"))
    require(isinstance(records, list))
    for entry in records:
        require(isinstance(entry, dict) and "id" in entry)
    return any(entry["id"] == name for entry in records)


def remove_bundle(s, name):
    require(re.fullmatch("trial-[0-9a-f]{24}", name))
    for _ in range(3):
        try:
            try:
                s.cli("sandboxgroup", "secret", "delete", "--name", name, "--yes", timeout=20)
            except (RuntimeError, subprocess.TimeoutExpired):
                pass
            if not has_bundle(s, name):
                return
        except (RuntimeError, subprocess.TimeoutExpired):
            pass
        time.sleep(2)
    raise RuntimeError("Temporary secret deletion not confirmed. Check pending-bundle immediately.")


def restore(s, bundle):
    try:
        # Detach the reference first. A failed update must not prevent secret removal.
        try:
            s.apply(policy(s.host))
        except Exception:
            s.cli("sandbox", "egress", "set", "--id", s.sid, "--default", "Deny")
    finally:
        remove_bundle(s, bundle)
    print("Confirmed temporary group secret absent", flush=True)
    (s.dir / "pending-bundle").unlink()


def install(s, bundle, value):
    require(re.fullmatch(r"[A-Za-z0-9._-]+", value))
    s.cli(
        "sandboxgroup",
        "secret",
        "set",
        "--name",
        bundle,
        "--from-stdin",
        data=b"INFERENCE=" + value.encode("ascii") + b"\n",
        timeout=25,
    )


def trace(s):
    log = json.loads(s.cli("sandbox", "egress", "decisions", "--id", s.sid, "-o", "json"))["networkEgress"]
    matches = [
        row["timestamp"]
        for row in log["allowed"]
        if row.get("host") == s.host
        and row.get("path") == PATH
        and row.get("scheme") == "https"
        and row.get("method") == "POST"
    ]
    print(
        "Sandbox egress HTTPS POSTs on exact Foundry path",
        len(matches),
        "other allowed",
        len(log["allowed"]) - len(matches),
        flush=True,
    )
    (s.dir / "egress-times.json").write_text(json.dumps(matches))
    require(len(matches) == len(log["allowed"]))


def correlate(responses, timestamps):
    """Cross-check distinct egress decisions for the short, sequential synthetic calls."""
    from datetime import datetime

    successes = [r for r in responses if r["auth"] == "user" and r["status"] == 200 and r.get("completed")]
    require(len(successes) == 3)
    available = [datetime.fromisoformat(t) for t in timestamps]
    for row in successes:
        when = datetime.fromisoformat(row["time"])
        require(available)
        nearest = min(available, key=lambda t: abs((t - when).total_seconds()))
        require(abs((nearest - when).total_seconds()) < 6)
        available.remove(nearest)
    return len(successes)


def audit(s):
    require(not (s.dir / "pending-bundle").exists() and not s.binding().get("rules"))
    trace(s)
    rows = [json.loads(line) for line in (s.dir / "responses.jsonl").read_text().splitlines()]
    timestamps = json.loads((s.dir / "egress-times.json").read_text())
    print("Matched distinct sandbox egress timestamps", correlate(rows, timestamps))


def run(s, mode):
    import secrets
    import signal
    from attribution import user_token

    marker = s.dir / "pending-bundle"
    if mode == "audit":
        return audit(s)
    if mode == "recover":
        try:
            restore(s, marker.read_text().strip())
        finally:
            s.apply({"defaultAction": "Deny", "trafficInspection": "Full", "rules": []})
        return
    require(not marker.exists())
    baseline = policy(s.host)
    current = s.binding()
    require(not current.get("rules") or current == baseline)
    if current != baseline:
        s.apply(baseline)
    try:
        require(s.binding() == baseline)
        s.call("anonymous", 1)
        if mode == "control":
            return
        require(mode in ("invalid", "user"))
        # The only authorised token source is this Mac's current interactive user.
        bundle = "trial-" + secrets.token_hex(12)
        require(not has_bundle(s, bundle))
        cfg = transform(s.host, bundle)
        if mode == "user":
            rows = [json.loads(line) for line in (s.dir / "responses.jsonl").read_text().splitlines()]
            require(not any(r["auth"] == "user" and r["status"] == 200 for r in rows))
        with marker.open("x") as out:
            out.write(bundle)

        def interrupt(*_):
            raise KeyboardInterrupt

        previous = signal.signal(signal.SIGTERM, interrupt)
        try:
            install(s, bundle, user_token(s.sub) if mode == "user" else "deliberately-invalid")
            require(has_bundle(s, bundle))
            s.apply(cfg)
            require(s.binding() == cfg)
            for sample in [3, 14, 35] if mode == "user" else [3]:
                s.call(mode, sample)
        finally:
            signal.signal(signal.SIGTERM, previous)
            restore(s, bundle)
        require(s.binding() == baseline)
        s.call("anonymous", 1)
    finally:
        s.apply({"defaultAction": "Deny", "trafficInspection": "Full", "rules": []})
        require(not s.binding().get("rules"))
        print("Restored deny-all. Sandbox retained.", flush=True)
        trace(s)


if __name__ == "__main__":
    import argparse
    import resource

    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["control", "invalid", "user", "recover", "audit"])
    parser.add_argument("--allow-temporary-group-token", action="store_true")
    args = parser.parse_args()
    require(args.mode != "user" or args.allow_temporary_group_token)
    run(Sandbox(), args.mode)
