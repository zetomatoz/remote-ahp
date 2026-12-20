"""Reconcile one isolated Copilot turn with ACA egress and private Foundry usage."""

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path

from attribution_report import key
from mac_proxy import azure, require


def instant(text):
    t = datetime.fromisoformat(text.replace("Z", "+00:00"))
    require(t.tzinfo is not None)
    return t


def scoped_posts(log, host, after):
    # Use the service clock for both the staging watermark and subsequent POSTs.
    fresh = [row for row in log["allowed"] if instant(row["timestamp"]) > instant(after)]
    require(
        all(
            r.get("host") == host
            and r.get("path") == "/openai/v1/responses"
            and r.get("scheme") == "https"
            and r.get("method") == "POST"
            for r in fresh
        )
    )
    return sorted([r["timestamp"] for r in fresh], key=instant)


def compare(events, posts, records, *, expected=2):
    require(expected >= 2 and len(events) == len(posts) == expected)
    require([u["seq"] for u in events] == list(range(1, expected + 1)))
    require(len(set(posts)) == expected)
    categories = {"RequestResponse": {}, "AzureOpenAIRequestUsage": {}}
    for record in records:
        rows = categories[record["cat"]]
        cid = key(record["cid"])
        require(cid and record["dep"] == "gpt-5-nano" and record["stream"] == "Streaming")
        require(cid not in rows or rows[cid] == record)
        rows[cid] = record
    requests, usage = categories.values()
    require(len(requests) == expected and requests.keys() == usage.keys())
    used = set()
    for event, post in zip(events, sorted(map(instant, posts))):
        require(event["model"] and event["endpoint"])
        require(abs((post - instant(event["start"])).total_seconds()) < 1)
        end = instant(event["end"])
        pair = (event["input"], event["output"])
        found = [
            cid
            for cid, r in requests.items()
            if cid not in used
            and r["caller"] == "user"
            and str(r["status"]) == "200"
            and r["op"] == "create-response"
            and (int(r["i"]), int(r["o"])) == pair
            and abs((end - instant(r["ts"])).total_seconds()) < 2
        ]
        require(len(found) == 1)
        cid = found[0]
        u = usage[cid]
        require((int(u["i"]), int(u["o"]), int(u["cached"])) == (*pair, event["cache"]))
        used.add(cid)
    return {k: sum(u[k] for u in events) for k in ("input", "output", "cache")}


def query(events):
    scope = os.environ["FID"]
    require("'" not in scope)
    user = key(azure("ad", "signed-in-user", "show", "--query", "id"))
    managed = key(
        azure(
            "identity", "show", "-g", os.environ["RG"], "-n", os.environ["FOUNDRY"], "--query", "principalId"
        )
    )
    require(user and managed and user != managed)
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
    times = [
        instant(events[0]["start"]) - timedelta(seconds=2),
        instant(events[-1]["end"]) + timedelta(minutes=5),
    ]
    span = "/".join(t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") for t in times)
    q = f"""AzureDiagnostics
    | where _ResourceId =~ '{scope}' and Category in ('RequestResponse','AzureOpenAIRequestUsage')
    | extend P=parse_json(properties_s)
    | where tostring(P.modelDeploymentName)=='gpt-5-nano' and tostring(P.streamType)=='Streaming'
    | project cat=Category,ts=TimeGenerated,cid=tostring(CorrelationId),caller=tostring(P.callerObjectId),
        status=ResultSignature,op=OperationName,dep=tostring(P.modelDeploymentName),
        i=iff(Category=='RequestResponse',tolong(P.promptTokens),tolong(P.promptTokens[0])),
        o=iff(Category=='RequestResponse',tolong(P.completionTokens),tolong(P.generatedTokens[0])),
        cached=tolong(P.cachedTokens[0]),stream=tostring(P.streamType)"""
    rows = azure(
        "monitor", "log-analytics", "query", "--workspace", ws, "--analytics-query", q, "--timespan", span
    )
    for row in rows:
        row["caller"] = "user" if key(row["caller"]) == user else "other"
    return rows


if __name__ == "__main__":
    folder = Path(os.environ["TRACKDIR"])
    events = json.loads((folder / "usage.json").read_text())
    posts = json.loads((folder / "session-posts.json").read_text())
    summary = compare(events, posts, query(events))
    print("Verified two signed-in user calls", summary, "total", summary["input"] + summary["output"])
