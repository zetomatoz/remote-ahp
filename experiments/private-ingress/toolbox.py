import json
import urllib.request
import urllib.error
import sys
import re

if not re.fullmatch("[a-z][a-z0-9]{2,40}", sys.argv[1]):
    raise SystemExit("Use a dedicated test account")

base = (
    "https://" + sys.argv[1] + ".services.ai.azure.com/api/projects/agent-test/toolboxes/aca-check/versions"
)


def post(url, body, session=None):
    req = urllib.request.Request(
        url + "?api-version=v1",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream"},
    )
    if session:
        req.add_header("Mcp-Session-Id", session)
    try:
        with urllib.request.urlopen(req, timeout=45) as result:
            raw = result.read(200000).decode()
            if raw.startswith(("event:", "data:")):
                raw = next(line[5:] for line in raw.splitlines() if line.startswith("data:"))
            return json.loads(raw) if raw else {}, result.headers.get("Mcp-Session-Id")
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e)["error"]
            print("HTTP", e.code, msg["code"])
        except Exception:
            print("HTTP", e.code)
        raise SystemExit(1)


if sys.argv[2] == "create":
    data, _ = post(
        base,
        dict(
            description="Read-only documentation check",
            tools=[
                dict(
                    type="mcp",
                    server_label="learn",
                    server_url="https://learn.microsoft.com/api/mcp",
                    require_approval="never",
                    allowed_tools=["microsoft_docs_search"],
                )
            ],
        ),
    )
    print("Created version", data["version"])
else:
    endpoint = base + "/" + str(int(sys.argv[2])) + "/mcp"
    session = None

    def rpc(op, params, i):
        global session
        packet = dict(jsonrpc="2.0", method=op, params=params)
        if i is not None:
            packet["id"] = i
        value, new_id = post(endpoint, packet, session)
        session = session or new_id
        if "error" in value:
            raise ValueError("MCP request failed")
        return value.get("result")

    hello = rpc(
        "initialize",
        dict(protocolVersion="2025-06-18", capabilities={}, clientInfo=dict(name="aca-check", version="1.0")),
        1,
    )
    print("MCP", hello["protocolVersion"], sorted(hello["capabilities"]))
    rpc("notifications/initialized", {}, None)
    tools = rpc("tools/list", {}, 2)["tools"]
    print("Discovered", [t["name"] for t in tools])
    (tool,) = [t for t in tools if t["name"].endswith("microsoft_docs_search")]
    result = rpc(
        "tools/call", dict(name=tool["name"], arguments={"query": "Azure Container Apps sandbox"}), 3
    )
    if "learn.microsoft.com" not in str(result) or result.get("isError") or len(tools) != 1:
        raise ValueError("Expected one Learn tool and a successful search")
    print("PASS Foundry Toolbox search")
