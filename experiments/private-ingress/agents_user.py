"""Short-lived delegated model route for a fresh signed-out Agents window."""

from pathlib import Path
import json
import os
import secrets
import signal
import time
from uuid import UUID

from attribution import user_token, verify
from mac_proxy import require
from model import inference
from sandbox_user import Sandbox, has_bundle, install, transform, restore, policy
from task import Task

DENY = {"defaultAction": "Deny", "trafficInspection": "Full", "rules": []}


class Agents(Sandbox):
    def __init__(self, task_name="delegated"):
        self.dir = Path(os.environ["TRACKDIR"])
        require(
            self.dir.is_absolute()
            and self.dir.stat().st_uid == os.getuid()
            and not self.dir.stat().st_mode & 0o077
        )
        t = self.task = Task(Path(os.environ["TRIALDIR"]))
        t.select(task_name)
        require(t.rec["phase"] == "ready" and t.vnet == os.environ["FOUNDRY"])
        self.sub, self.rg, self.group, self.name = t.sub, t.rg, t.group, t.vnet
        self.host = self.name + ".services.ai.azure.com"
        self.sid = str(UUID((self.dir / "target").read_text().strip()))
        self.label = t.run + "-" + task_name
        require(t.check_host() == self.sid)
        verify(self.sub, self.rg, self.name)

    def binding(self):
        records = json.loads(self.cli("sandbox", "list", "-o", "json"))
        active = [r for r in records if r["state"].lower() not in ("stopped", "suspended")]
        require(len(active) == 1)
        row = active[0]
        require(row["id"] == self.sid and row["labels"]["trial"] == self.label)
        require(
            row["state"].lower() == "running"
            and self.name in (row.get("vnetConnectionName"), row.get("customerVnetConnectionName"))
        )
        p = row["egressPolicy"]
        require(p["defaultAction"] == "Deny")
        return p


def wait_stop(path, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline and not path.exists():
        time.sleep(1)


def decisions(s):
    return json.loads(s.cli("sandbox", "egress", "decisions", "--id", s.sid, "-o", "json"))["networkEgress"]


def capture(s, watermark):
    from agents_evidence import scoped_posts

    posts = scoped_posts(decisions(s), s.host, watermark)
    (s.dir / "session-posts.json").write_text(json.dumps(posts))
    remote = Path(__file__).with_name("agents_usage.py").read_text()
    rows = json.loads(
        s.task.remote(
            s.sid,
            "docker exec -i -u acadev -e HOME=/home/acadev -w /workspace acawss-dotnet python3 -IB - <<'INNER'\n"
            + remote
            + "\nINNER",
        )
    )
    (s.dir / "usage.json").write_text(json.dumps(rows))
    print("Remote Copilot usage events", len(rows), "sandbox model POSTs", len(posts))


def lease(s):
    marker = s.dir / "pending-bundle"
    end = s.dir / "end-grant"
    require(not end.exists() and not marker.exists() and not s.binding().get("rules"))
    bundle = "trial-" + secrets.token_hex(12)
    require(not has_bundle(s, bundle))
    watermark = max(x["timestamp"] for x in decisions(s)["allowed"])
    cfg = transform(s.host, bundle)
    with marker.open("x") as f:
        f.write(bundle)
    try:
        try:
            install(s, bundle, user_token(s.sub))
            require(has_bundle(s, bundle))
            s.apply(cfg)
            require(s.binding() == cfg)
            print("Temporary model-only user injection active for at most 6 minutes", flush=True)
            (s.dir / "grant-ready").touch()
            wait_stop(end, 360)
        finally:
            restore(s, bundle)
        require(s.binding() == policy(s.host))
        capture(s, watermark)
        require(inference(s.task, s.sid).startswith(("401 ", "403 ")))
    finally:
        s.apply(DENY)
        require(not s.binding().get("rules"))
        print("Egress back to deny-all", flush=True)


if __name__ == "__main__":
    import argparse
    import resource

    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["grant-for-session", "recover"])
    args = parser.parse_args()

    def interrupt(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    trial = Agents()
    if args.action == "recover":
        try:
            restore(trial, (trial.dir / "pending-bundle").read_text().strip())
        finally:
            trial.apply(DENY)
    else:
        lease(trial)
