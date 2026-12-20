"""Verify the remote Copilot turn against ACA egress and both Foundry log categories."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
import json
import os

from agents_evidence import compare, instant, query
from attribution_report import key
from mac_proxy import require, azure


def tool_rows(posts):
    scope = os.environ["FID"]
    require("'" not in scope)
    user = key(azure("ad", "signed-in-user", "show", "--query", "id"))
    require(user)
    ws = azure(
        "monitor",
        "log-analytics",
        "workspace",
        "show",
        "-g",
        os.environ["RG"],
        "-n",
        os.environ["LA"],
        "--query",
        "customerId",
    )
    start = min(map(instant, posts)) - timedelta(seconds=2)
    end = max(map(instant, posts)) + timedelta(seconds=10)
    span = "/".join(t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") for t in (start, end))
    q = f"""AzureDiagnostics
    | where _ResourceId =~ '{scope}' and Category == 'RequestResponse'
    | where OperationName == 'Projects_Wildcard_Post'
    | extend P=parse_json(properties_s)
    | where tostring(split(tostring(P.path),'?')[0]) endswith_cs '/api/projects/agent-test/toolboxes/aca-check/versions/1/mcp'
    | project ticks=tostring(P.requestTime), cid=tostring(CorrelationId), status=tostring(ResultSignature),
              uid=tostring(P.objectId)"""
    rows = azure(
        "monitor", "log-analytics", "query", "--workspace", ws, "--analytics-query", q, "--timespan", span
    )
    for row in rows:
        row["user"] = key(row.pop("uid")) == user
    return rows


def check_tool_records(posts, rows):
    # In this run requestTime behaved like UTC .NET ticks. Fail on schema drift.
    unique = {}
    for row in rows:
        cid = key(row["cid"])
        require(cid and row["user"] and str(row["status"]) == "200")
        require(cid not in unique or unique[cid] == row)
        unique[cid] = row
    require(len(unique) == len(posts) > 0)
    epoch = datetime(1, 1, 1, tzinfo=timezone.utc)
    times = sorted(epoch + timedelta(microseconds=int(r["ticks"]) // 10) for r in unique.values())
    deltas = [abs((a - b).total_seconds()) for a, b in zip(times, sorted(map(instant, posts)))]
    require(max(deltas) < 0.25)
    return round(1000 * max(deltas), 3)


def check_search(tools, posts):
    events = [x for x in tools if x["learn"]]
    require([x["kind"] for x in events] == ["tool.execution_start", "tool.execution_complete"])
    first, last = events
    require(last["success"])
    require(any(instant(first["ts"]) <= instant(t) <= instant(last["ts"]) for t in posts))


if __name__ == "__main__":
    f = Path(os.environ["TRACKDIR"])
    calls = json.loads((f / "usage.json").read_text())
    posts = json.loads((f / "posts.json").read_text())
    tools = json.loads((f / "tools.json").read_text())
    check_search(tools, posts["tool"])
    print("One successful remote Learn search,", len(posts["tool"]), "MCP protocol POSTs")
    lag = check_tool_records(posts["tool"], tool_rows(posts["tool"]))
    print("All Toolbox POSTs matched the user. Maximum sorted time difference (ms)", lag)
    report = compare(calls, posts["model"], query(calls), expected=len(calls))
    print(
        "Verified model calls attributed to the signed-in user",
        len(calls),
        report,
        "total",
        report["input"] + report["output"],
    )
