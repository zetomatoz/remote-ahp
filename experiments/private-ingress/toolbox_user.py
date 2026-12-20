"""Disposable Agents trial using two route-specific delegated Entra tokens."""

from contextlib import contextmanager
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import secrets
import signal
from urllib.parse import urlsplit

from agents_connect import connect
from agents_evidence import instant
from agents_user import Agents, DENY, decisions, wait_stop
from attribution import user_token
from desktop_toolbox import AUDIENCE, LEARN, PROBE, endpoint, switch
from mac_proxy import azure, require
from model import PATH, apply, child, inference
from sandbox_user import has_bundle, policy, remove_bundle, transform


def routes(name, bundle=None, *, both=True):
    url = urlsplit(endpoint(name, "1"))
    cfg = transform(url.hostname, bundle) if bundle else policy(url.hostname)
    rule = deepcopy(cfg["rules"][0])
    rule["match"]["path"] = url.path
    if bundle:
        rule["action"]["headers"][1]["valueRef"]["secretRef"]["secretKey"] = "TOOLBOX"
    if not both:
        cfg["rules"].clear()
    cfg["rules"].append(rule)
    return cfg


def discover(t, sid, ip):
    return child(t, sid, f"url={endpoint(t.vnet, '1')!r}\nip={ip!r}\n" + PROBE).strip()


def setup(t, sid, ip):
    try:
        apply(t, sid, routes(t.vnet))
        status = discover(t, sid, ip)
        require(status in ("401", "403"))
        print("Anonymous Toolbox", status, flush=True)
        switch(t, sid, endpoint(t.vnet, "1"), enable=True)
    finally:
        apply(t, sid, DENY)


def clear(s, bundle):
    require(re.fullmatch(r"trial-[0-9a-f]{24}", bundle))
    try:
        s.apply(DENY)
    finally:
        remove_bundle(s, bundle)
    require(not s.binding().get("rules"))
    (s.dir / "pending-bundle").unlink()
    print("Temporary secret removed and deny-all confirmed", flush=True)


def install(s, bundle, both):
    me = azure("ad", "signed-in-user", "show", "--query", "id")
    tokens = {"TOOLBOX": user_token(s.sub, AUDIENCE)}
    if both:
        tokens["INFERENCE"] = user_token(s.sub)
    require(me and me == azure("ad", "signed-in-user", "show", "--query", "id"))
    require(all(re.fullmatch(r"[A-Za-z0-9._-]+", v) for v in tokens.values()))
    body = "".join(k + "=" + v + "\n" for k, v in tokens.items()).encode("ascii")
    s.cli("sandboxgroup", "secret", "set", "--name", bundle, "--from-stdin", data=body, timeout=25)


@contextmanager
def grant(s, *, both):
    marker = s.dir / "pending-bundle"
    require(not marker.exists() and not s.binding().get("rules"))
    bundle = "trial-" + secrets.token_hex(12)
    require(not has_bundle(s, bundle))
    cfg = routes(s.name, bundle, both=both)
    with marker.open("x") as f:
        f.write(bundle)
    try:
        install(s, bundle, both)
        require(has_bundle(s, bundle))
        s.apply(cfg)
        require(s.binding() == cfg)
        yield
    finally:
        clear(s, bundle)


def preflight(s):
    with grant(s, both=False):
        result = discover(s.task, s.sid, (s.dir / "ip").read_text())
        if result in ("401", "403"):
            print("Delegated discovery denied", result, flush=True)
        tools = json.loads(result)
        require(tools == [LEARN])
        # Show only the verified route and allowlisted result. Never print raw MCP payloads.
        path = urlsplit(endpoint(s.name, "1")).path
        print(f"Foundry via private endpoint from the .NET container\n{path}", flush=True)
        print(f"MCP tools/list returned one tool: {tools[0]} (no search executed)", flush=True)
    (s.dir / "discovered").write_text(s.sid)


def posts(log, after, name):
    url = urlsplit(endpoint(name, "1"))
    paths = {PATH: "model", url.path: "tool"}
    out = {"model": [], "tool": []}
    for r in log["allowed"]:
        if instant(r["timestamp"]) <= instant(after):
            continue
        require(
            r["host"] == url.hostname
            and r["scheme"] == "https"
            and r["method"] == "POST"
            and r["path"] in paths
        )
        out[paths[r["path"]]].append(r["timestamp"])
    return {k: sorted(v, key=instant) for k, v in out.items()}


def capture(s, watermark):
    found = posts(decisions(s), watermark, s.name)
    (s.dir / "posts.json").write_text(json.dumps(found))
    print("Session HTTPS POSTs", {k: len(v) for k, v in found.items()}, flush=True)
    for target, source in [("usage", "agents_usage.py"), ("tools", "toolbox_events.py")]:
        script = Path(__file__).with_name(source).read_text()
        data = json.loads(child(s.task, s.sid, script))
        (s.dir / (target + ".json")).write_text(json.dumps(data))
        print("Remote", target, len(data), flush=True)


def negatives(s):
    try:
        s.apply(routes(s.name))
        model = inference(s.task, s.sid).split()[0]
        tool = discover(s.task, s.sid, (s.dir / "ip").read_text())
        require(model in ("401", "403") and tool in ("401", "403"))
        print("After removal, model", model, "Toolbox", tool, flush=True)
    finally:
        s.apply(DENY)
        require(not s.binding().get("rules"))


def trial(s):
    end = s.dir / "end-grant"
    require(not end.exists() and (s.dir / "discovered").read_text() == s.sid)
    watermark = max((x["timestamp"] for x in decisions(s)["allowed"]), key=instant)
    (s.dir / "baseline").write_text(watermark)
    with grant(s, both=True):
        print("Two delegated routes active for at most 8 minutes", flush=True)
        (s.dir / "grant-ready").touch()
        wait_stop(end, 480)
    try:
        capture(s, watermark)
    finally:
        negatives(s)


if __name__ == "__main__":
    import argparse
    import resource

    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["connect", "preflight", "trial", "recover"])
    p.add_argument("--task", choices=["tooluser", "tooluser-demo"], default="tooluser")
    args = p.parse_args()

    def interrupt(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    if args.action == "connect":
        connect(args.task, before_transport=setup)
    else:
        s = Agents(args.task)
        if args.action == "recover":
            clear(s, (s.dir / "pending-bundle").read_text().strip())
        elif args.action == "preflight":
            preflight(s)
        else:
            trial(s)
