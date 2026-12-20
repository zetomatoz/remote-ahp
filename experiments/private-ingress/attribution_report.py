"""Compare local response metadata with the user ID recorded by Foundry. No prompt, ID or tokens printed."""

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID
import json
import os

from mac_proxy import azure, require


def key(value):
    try:
        return UUID(str(value)).hex
    except ValueError:
        return None


def compare(local, records, who):
    require(key(who) is not None)
    by_id = defaultdict(list)
    for row in records:
        cid = key(row.get("correlation"))
        if cid:
            by_id[cid].append(row)
    checked = set()
    counts = Counter()
    print("Matched by service request IDs, totals include only verified user matches")
    for item in local:
        ids = {key(item["ids"].get(n)) for n in ("apim-request-id", "x-request-id", "x-ms-request-id")}
        found = set(by_id).intersection(ids)
        if len(found) != 1:
            print(item["time"], item["auth"], item["status"], "no unique correlation match")
            continue
        (cid,) = found
        if cid in checked:
            continue
        checked.add(cid)
        values = {
            (
                key(row.get("caller")),
                row.get("prompt"),
                row.get("completion"),
                row.get("deployment"),
                str(row.get("status")),
            )
            for row in by_id[cid]
        }
        if len(values) != 1:
            print(item["time"], "ambiguous records")
            continue
        ((oid, prompt, completion, deployment, status),) = values
        caller = "missing" if not oid else "signed-in user" if oid == key(who) else "other"
        print(item["time"], item["status"], caller, "input", prompt, "output", completion)
        if (
            item["status"] == 200
            and status == "200"
            and item.get("completed") is True
            and caller == "signed-in user"
            and item["auth"] == "user"
            and deployment == "gpt-5-nano"
        ):
            if (
                prompt is None
                or completion is None
                or (int(prompt), int(completion)) != (item["input"], item["output"])
            ):
                print("Usage discrepancy")
                continue
            counts.update(requests=1, input=int(prompt), output=int(completion))
    return dict(counts)


def timespan(rows):
    # The latest diagnostic rows can arrive long after the client exits.
    require(rows)
    times = [datetime.fromisoformat(row["time"]) for row in rows]
    require(all(t.tzinfo is not None for t in times))
    margin = timedelta(minutes=2)
    return "/".join(
        t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        for t in (min(times) - margin, max(times) + margin)
    )


def selected_rows(rows, since):
    if since:
        require(since.tzinfo is not None)
        rows = [row for row in rows if datetime.fromisoformat(row["time"]) >= since]
    require(rows)
    return sorted(rows, key=lambda row: datetime.fromisoformat(row["time"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--since", type=datetime.fromisoformat, help="Start of a separate trial window, ISO 8601 with offset"
    )
    args = parser.parse_args()
    scope = os.environ["FID"]
    require("'" not in scope)
    ws = azure(
        "monitor", "log-analytics", "workspace", "show", "-g", os.environ["RG"], "-n", os.environ["LA"]
    )
    who = azure("ad", "signed-in-user", "show", "--query", "id")
    rows = [
        json.loads(line)
        for f in Path(os.environ["TRACKDIR"]).glob("*.jsonl")
        for line in f.read_text().splitlines()
    ]
    rows = selected_rows(rows, args.since)
    print("Trial window including two minutes of margin", timespan(rows))
    q = f"""AzureDiagnostics
    | where _ResourceId =~ '{scope}' and Category == 'RequestResponse'
    | extend P = parse_json(tostring(column_ifexists('properties_s','{{}}')))
    | project correlation=tostring(CorrelationId), status=tostring(ResultSignature), caller=tostring(P.callerObjectId),
        deployment=tostring(P.modelDeploymentName), prompt=tolong(P.promptTokens),
        completion=tolong(P.completionTokens)
    """
    logs = azure(
        "monitor",
        "log-analytics",
        "query",
        "--workspace",
        ws["customerId"],
        "--analytics-query",
        q,
        "--timespan",
        timespan(rows),
    )
    print("Per-request records", len(logs), "with caller", sum(bool(r.get("caller")) for r in logs))
    expected = sum(r["status"] == 200 and r["auth"] == "user" and r.get("completed") is True for r in rows)
    totals = compare(rows, logs, who)
    print("Successful user requests verified", totals)
    if not expected or totals.get("requests", 0) != expected:
        raise SystemExit("Attribution incomplete. Check ingestion, caller and usage before claiming a match.")
    print("Total verified tokens", totals["input"] + totals["output"])


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        raise SystemExit("Foundry reconciliation stopped: " + type(exc).__name__) from None
