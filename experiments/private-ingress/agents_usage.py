"""Run in the fresh .NET child. Emit only numerical usage data and test model checks."""

from pathlib import Path
import json
import datetime

(f,) = (Path.home() / ".copilot").rglob("*.jsonl")
rows = []
for line in f.read_text().splitlines():
    obj = json.loads(line)
    if obj.get("type") == "session.usage_record":
        u = obj["data"]["usage"]
        when = datetime.datetime.fromisoformat(obj["timestamp"].replace("Z", "+00:00"))
        start = when - datetime.timedelta(milliseconds=u["duration"])
        rows.append(
            dict(
                start=start.isoformat(),
                end=when.isoformat(),
                seq=u["accounting"]["sequence"],
                input=u["inputTokens"],
                output=u["outputTokens"],
                cache=u["cacheReadTokens"],
                model="gpt-5-nano" in str(u["model"]),
                endpoint="responses" in str(u["apiEndpoint"]).lower(),
            )
        )
print(json.dumps(rows))
