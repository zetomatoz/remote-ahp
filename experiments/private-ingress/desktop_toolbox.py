"""Opt in to one read-only Foundry Toolbox tool in a disposable remote Copilot profile."""

import json
import re
from urllib.parse import urlsplit

from model import apply, child, policy, transform
from probe import check

AUDIENCE = "https://ai.azure.com"
LEARN = "learn___microsoft_docs_search"


def endpoint(name, version):
    check(re.fullmatch("[a-z][a-z0-9]{2,40}", name), "Invalid account")
    check(re.fullmatch(r"[1-9][0-9]{0,8}", version), "Expected a numeric toolbox version")
    return (
        f"https://{name}.services.ai.azure.com/api/projects/agent-test/toolboxes/"
        f"aca-check/versions/{version}/mcp?api-version=v1"
    )


def route(name, mid, version, *, authenticated):
    base = policy(name, mid, True)
    url = urlsplit(endpoint(name, version))
    host, path = url.hostname, url.path
    rule = transform(host, path, mid, AUDIENCE)
    if not authenticated:
        rule["action"] = {"type": "Allow"}
    base["rules"].append(rule)
    return base, url.geturl()


def config(url):
    return {"mcpServers": {"foundry": {"type": "http", "url": url, "tools": [LEARN]}}}


def switch(task, sid, url, *, enable):
    # Replace only our exact, disposable fixture. Never merge unknown servers or credentials.
    local = {
        "mcpServers": {
            "aca": {
                "type": "local",
                "command": "python3",
                "args": ["-I", "/opt/acawss/session_mcp.py"],
                "tools": ["session_stamp"],
            }
        }
    }
    before, after = (local, config(url)) if enable else (config(url), local)
    code = (
        f"before={before!r}\nafter={after!r}\n"
        + """
import json, os, pathlib, tempfile
p=pathlib.Path.home()/".copilot"/"mcp-config.json"
if p.is_symlink() or json.loads(p.read_text()) not in (before, after):
    raise ValueError("Unexpected remote MCP config")
with tempfile.NamedTemporaryFile(mode="w", dir=p.parent, delete=False) as f:
    json.dump(after, f)
os.replace(f.name, p)
print("configured", *after["mcpServers"])
"""
    )
    expect = "configured foundry" if enable else "configured aca"
    check(child(task, sid, code).strip() == expect, "Could not verify remote MCP registration")


# This separate preflight never invokes a tool. Copilot must do that in the desktop turn.
PROBE = """
import json, urllib.request, urllib.error, socket, ipaddress
from urllib.parse import urlsplit
ips = set(socket.gethostbyname_ex(urlsplit(url).hostname)[2])
if ips != {ip} or not ipaddress.ip_address(ip).is_private:
    raise ValueError("Toolbox IP differs from private endpoint")
session = None
def post(method, params, ident):
    global session
    pkt = {"jsonrpc": "2.0", "method": method, "params": params}
    if ident is not None:
        pkt["id"] = ident
    headers = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    if session:
        headers["Mcp-Session-Id"] = session
    req = urllib.request.Request(url, data=json.dumps(pkt).encode(), headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        session = session or response.headers.get("Mcp-Session-Id")
        raw = response.read(200000).decode()
        if raw.startswith(("event:", "data:")):
            raw = next(line[5:] for line in raw.splitlines() if line.startswith("data:"))
        if ident is not None:
            return json.loads(raw)["result"]
try:
    hello = post("initialize", {"protocolVersion":"2025-06-18","capabilities":{},
        "clientInfo":{"name":"aca-desktop-check","version":"1"}}, 1)
    post("notifications/initialized", {}, None)
    print(json.dumps([t["name"] for t in post("tools/list", {}, 2)["tools"]]))
except urllib.error.HTTPError as e:
    print(e.code)
"""


def services_ip(nic, name):
    # One Foundry endpoint can own separate addresses for its three DNS names.
    host = name + ".services.ai.azure.com"
    matches = [
        item["privateIPAddress"]
        for item in nic["ipConfigurations"]
        if host in item.get("privateLinkConnectionProperties", {}).get("fqdns", [])
    ]
    check(len(matches) == 1, "Expected one endpoint IP for the Foundry services host")
    return matches[0]


def set_toolbox(task, version, *, enable):
    check(task.rec["phase"] == "ready" and task.vnet, "Need a connected private Foundry task")
    sid = task.check_host()
    name = task.vnet
    attr = ("-g", task.rg, "-n", name)
    ident = task.azure("identity", "show", *attr)
    check(ident["tags"]["acaTaskTrial"] == name, "Unexpected identity")
    mid = ident["id"]
    base = policy(name, mid, True)
    trusted, url = route(name, mid, version, authenticated=True)
    if not enable:
        apply(task, sid, base)
        switch(task, sid, url, enable=False)
        task.rec.pop("desktop_toolbox", None)
        task.write("ready")
        print("Model-only egress and local stamp restored")
        return
    account = task.azure("cognitiveservices", "account", "show", *attr)
    props = account["properties"]
    check(
        account["tags"]["acaTaskTrial"] == name
        and props["disableLocalAuth"] is True
        and props["publicNetworkAccess"] == "Disabled",
        "Expected a private, keyless account",
    )
    pe = task.azure("network", "private-endpoint", "show", *attr)
    (link,) = pe["privateLinkServiceConnections"]
    check(
        link["privateLinkServiceId"].lower() == account["id"].lower()
        and link["privateLinkServiceConnectionState"]["status"] == "Approved",
        "Wrong endpoint",
    )
    nic = task.azure("network", "nic", "show", "--ids", pe["networkInterfaces"][0]["id"])
    ip = services_ip(nic, name)
    probe = f"url={url!r}\nip={ip!r}\n" + PROBE
    try:
        anonymous, _ = route(name, mid, version, authenticated=False)
        apply(task, sid, anonymous)
        result = child(task, sid, probe).strip()
        print("Anonymous Toolbox initialize", result[:60], flush=True)
        check(result in ("401", "403"), "Expected an authentication denial")
        apply(task, sid, trusted)
        result = child(task, sid, probe).strip()
        print("Managed identity discovery", result[:100], flush=True)
        check(result == json.dumps([LEARN]), "Expected exactly the Learn search tool")
        switch(task, sid, url, enable=True)
        task.rec["desktop_toolbox"] = version
        task.write("ready")
    except BaseException:
        apply(task, sid, base)
        raise
    print("PASS private Toolbox, no client credentials. Start a fresh Agents session.")
