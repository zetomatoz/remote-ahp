"""Remote event summaries only. Never output prompts, tool arguments, IDs or results."""

import json
from pathlib import Path

(f,) = (Path.home() / ".copilot").rglob("*.jsonl")
calls = {}
events = []
for line in f.read_text().splitlines():
    obj = json.loads(line)
    kind = obj.get("type")
    if kind not in ("tool.execution_start", "tool.execution_complete"):
        continue
    data = obj["data"]
    uid = data.get("toolCallId")
    if kind == "tool.execution_start":
        name = data.get("toolName", "")
        learn = name.endswith("learn___microsoft_docs_search")
        calls[uid] = learn
    events.append(
        dict(ts=obj["timestamp"], kind=kind, learn=calls.get(uid, False), success=data.get("success") is True)
    )
print(json.dumps(events))
