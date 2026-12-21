"""Count each source line and branch once, including TrialCommand shared by two apps."""
import json
import os
import sys
from collections import defaultdict
from html import escape
from pathlib import Path

output = Path(sys.argv[1])
modules = json.loads((output / "coverage.json").read_text())
required = {"remote-ahp.dll", "RemoteAHP.Trial.dll", "Controller.dll", "trial.dll", "relay.dll"}
if missing := required - modules.keys():
    sys.exit(f"Missing coverage modules: {sorted(missing)}")

files = defaultdict(lambda: ({}, {}))
for assembly in required:
    if not modules[assembly]:
        sys.exit(f"Empty coverage for {assembly}")
    for source, classes in modules[assembly].items():
        path = Path(source).resolve().relative_to(Path.cwd()).as_posix()
        lines, branches = files[path]
        for methods in classes.values():
            for method, points in methods.items():
                for number, hits in points["Lines"].items():
                    line = int(number)
                    lines[line] = lines.get(line, False) or hits > 0
                for branch in points["Branches"]:
                    key = (branch["Line"], method, branch["Ordinal"], branch["Path"])
                    branches[key] = branches.get(key, False) or branch["Hits"] > 0


def scope(path):
    if path.startswith("src/"):
        return "Client"
    if path.startswith("trial/Bridge/") or path == "trial/relay.cs":
        return "Trial transport"
    return "Trial controller"


def counts(paths, index):
    return sum(sum(files[p][index].values()) for p in paths), sum(len(files[p][index]) for p in paths)


def ratio(hit, total):
    return f"{100 * hit / total:.1f}% ({hit}/{total})" if total else "—"


# Thresholds apply to unrounded metrics. Raise the floors as coverage grows.
limits = {"Client": (95, 90), "Trial controller": (85, 0), "Trial transport": (80, 0), "Overall": (90, 0)}
failures = []
summary = ["## C# coverage", "", "| Scope | Lines | Branches | Required |", "|---|---|---|---|"]
html = ["""<!doctype html><html lang="en"><meta charset="utf-8"><title>Remote AHP coverage</title>
<style>body{max-width:1100px;margin:3em auto;font:16px/1.6 system-ui;color:#153247}
table{border-collapse:collapse;width:100%}td,th{text-align:left;border-bottom:1px solid #ccd;padding:8px}
summary{cursor:pointer;padding:6px}pre{overflow:auto;font-size:13px}pre span{display:block}
.hit{background:#e3f7ee}.miss{background:#ffe5df}.partial{background:#fff0c7}</style>
<h1>Remote AHP · C# coverage</h1><table><tr><th>Scope</th><th>Lines</th><th>Branches</th><th>Required</th></tr>"""]
for group, (line_floor, branch_floor) in limits.items():
    paths = [p for p in files if group == "Overall" or scope(p) == group]
    line, branch = counts(paths, 0), counts(paths, 1)
    goal = f"{line_floor}% lines" + (f", {branch_floor}% branches" if branch_floor else "")
    for metric, (hit, total), floor in [("lines", line, line_floor), ("branches", branch, branch_floor)]:
        if floor and (not total or 100 * hit < floor * total):
            failures.append(f"{group} {metric} below {floor}%")
    cells = [group, ratio(*line), ratio(*branch), goal]
    summary.append("| " + " | ".join(cells) + " |")
    html.append("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>")

html.append("""</table><p>Shared source is counted once. Open a file for details.
<span class="hit">Covered</span> · <span class="miss">Missed</span> ·
<span class="partial">Incomplete branch coverage</span>. Branch counts appear before the source.</p>""")
for path, (lines, branches) in sorted(files.items()):
    html.append(f"<details><summary>{escape(path)} · {ratio(sum(lines.values()), len(lines))} lines"
                f" · {ratio(sum(branches.values()), len(branches))} branches</summary><pre>")
    by_line = defaultdict(list)
    for key, hit in branches.items():
        by_line[key[0]].append(hit)
    for i, text in enumerate(Path(path).read_text().splitlines(), 1):
        points = by_line[i]
        marker = f"{sum(points)}/{len(points)}" if points else ""
        style = "miss" if lines.get(i) is False else "partial" if not all(points) else "hit" if i in lines else ""
        html.append(f'<span class="{style}">{i:4} {marker:>6}   {escape(text)}</span>')
    html.append("</pre></details>")
(output / "index.html").write_text("".join(html) + "</html>")
report = "\n".join(summary + ["", *failures]) + "\n"
print(report)
if "GITHUB_STEP_SUMMARY" in os.environ:
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as log:
        log.write(report)
if failures:
    sys.exit(1)
