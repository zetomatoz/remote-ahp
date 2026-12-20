"""Keyless GPT-5 nano smoke test for a dedicated private Foundry test account."""

import json
import re
import time

from pair_trial import HERE
from probe import check

PATH = "/openai/v1/responses"
AUDIENCE = "https://cognitiveservices.azure.com"


def transform(host, path, identity, audience=AUDIENCE):
    source = dict(
        type="UserAssigned", identityResourceId=identity, resource=audience, format="Bearer {value}"
    )
    headers = [
        dict(name="api-key", operation="Remove"),
        dict(name="Authorization", operation="Set", valueRef=dict(managedIdentityRef=source)),
    ]
    return dict(
        match=dict(host=host, path=path, methods=["POST"]), action=dict(type="Transform", headers=headers)
    )


def policy(name, identity, authenticated):
    check(re.fullmatch("[a-z][a-z0-9]{2,40}", name), "Invalid dedicated account")
    model = name + ".services.ai.azure.com"
    rule = transform(model, PATH, identity)
    if not authenticated:
        rule["action"] = dict(type="Allow")
    rules = [rule]
    return dict(defaultAction="Deny", trafficInspection="Full", rules=rules)


def apply(task, sid, data):
    path = task.folder / "policy.json"
    path.write_text(json.dumps(data))
    task.sandbox("egress", "apply", "--id", sid, "--file", str(path))
    time.sleep(5)


def child(task, sid, script):
    return task.remote(
        sid,
        "docker exec -i -u acadev -e HOME=/home/acadev -w /workspace acawss-dotnet python3 -I - <<'PY'\n"
        + script
        + "\nPY",
    )


def inference(task, sid):
    host = task.vnet + ".services.ai.azure.com"
    status = child(
        task,
        sid,
        f"url = 'https://{host}{PATH}'\n"
        + """
import json, urllib.request, urllib.error
payload = dict(model="gpt-5-nano", input="Reply with only OK", max_output_tokens=128,
               reasoning={"effort":"minimal"}, store=False)
request = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type":"application/json"})
try:
    with urllib.request.urlopen(request, timeout=45) as response:
        data = json.load(response)
        print(response.status, data["status"], data["model"], data["usage"]["total_tokens"])
except urllib.error.HTTPError as error:
    try:
        code = str(json.load(error).get("error", {}).get("code", "unknown"))[:50]
    except Exception:
        code = "non-json"
    print(error.code, code)
""",
    )
    print("Inference", status[:120], flush=True)
    return status


def configure_model(task, sid):
    name = task.vnet
    account = task.azure("cognitiveservices", "account", "show", "-g", task.rg, "-n", name)
    props = account["properties"]
    check(
        props["publicNetworkAccess"] == "Disabled"
        and props["disableLocalAuth"] is True
        and account["tags"]["acaTaskTrial"] == name,
        "Need a private, keyless trial account",
    )
    identity = task.azure("identity", "show", "-g", task.rg, "-n", name)
    check(identity["tags"]["acaTaskTrial"] == name, "Wrong identity")
    mid = identity["id"]
    task.remote(
        sid,
        """set -eu
docker exec acawss-dotnet cat /tmp/aca.crt | cmp /usr/local/share/ca-certificates/adc-proxy-ca.crt -
docker exec acawss-dotnet sh -ec '
  install -m 644 /tmp/aca.crt /usr/local/share/ca-certificates/adc-proxy-ca.crt
  update-ca-certificates >/tmp/test-ca.log 2>&1'
""",
    )
    try:
        apply(task, sid, policy(name, mid, False))
        check(inference(task, sid).startswith(("401 ", "403 ")), "Anonymous inference not denied by Foundry")
        apply(task, sid, policy(name, mid, True))
        check(inference(task, sid).startswith("200 completed gpt-5-nano"), "No verified Entra inference")
        setup_tool(task, sid)
    except BaseException:
        task.sandbox("egress", "set", "--id", sid, "--default", "Deny")
        raise


def setup_tool(task, sid):
    task.upload(sid, HERE / "session_mcp.py", "session_mcp.py")
    task.remote(sid, "chmod 644 /opt/acawss/session_mcp.py")
    print(
        child(
            task,
            sid,
            """
import json, pathlib, subprocess
p = pathlib.Path.home() / ".copilot"
p.mkdir(mode=0o700, exist_ok=True)
config = p / "mcp-config.json"
args = ["-I", "/opt/acawss/session_mcp.py"]
tool = {"type":"local", "command":"python3", "args":args, "tools":["session_stamp"]}
settings = {"mcpServers":{"aca":tool}}
if config.exists() and json.loads(config.read_text()) != settings:
    raise ValueError("Refusing to replace MCP configuration")
config.write_text(json.dumps(settings))
req = [{"jsonrpc":"2.0","id":i,"method":m,"params":params} for i,(m,params) in enumerate([
    ("initialize",{}),("tools/list",{}),("tools/call",{"name":"session_stamp","arguments":{}})])]
output = subprocess.check_output(["python3",*args],input="".join(json.dumps(r)+"\\n" for r in req),text=True)
a,b,c = [json.loads(line)["result"] for line in output.splitlines()]
assert list(a["capabilities"]) == ["tools"] and b["tools"][0]["name"] == "session_stamp"
print(c["content"][0]["text"])
""",
        ),
        flush=True,
    )


def toolbox(task, version):
    check(task.vnet and task.rec["phase"] == "ready", "Need a running keyless task")
    sid = task.check_host()
    mid = task.azure("identity", "show", "-g", task.rg, "-n", task.vnet)["id"]
    base = policy(task.vnet, mid, True)
    rule = transform(
        task.vnet + ".services.ai.azure.com",
        "/api/projects/agent-test/toolboxes/aca-check/versions"
        + ("*" if version == "create" else "/" + str(int(version)) + "/mcp*"),
        mid,
        "https://ai.azure.com",
    )
    try:
        apply(task, sid, dict(base, rules=base["rules"] + [rule]))
        prefix = f"import sys\nsys.argv=['toolbox', {task.vnet!r}, {version!r}]\n"
        result = child(task, sid, prefix + (HERE / "toolbox.py").read_text())
        print(result)
        check("Created version" in result or "PASS Foundry Toolbox" in result, "Toolbox check failed")
    finally:
        apply(task, sid, base)
