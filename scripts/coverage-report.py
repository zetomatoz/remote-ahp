"""Report and gate production and demo coverage from one Coverlet run."""
import argparse
import json
import os
from collections import defaultdict
from html import escape
from pathlib import Path

# Minimum line and branch percentages. Compare counts before rounding.
limits = {
    "production": {"Client": (95, 90)},
    "demo": {"Demo controller": (85, 0), "Demo transport": (80, 0)},
    "overall": {"Overall": (90, 0)},
}
production = {"remote-ahp.dll"}
demo = {"RemoteAHP.Demo.dll", "Controller.dll", "demo.dll", "relay.dll"}
required = {"production": production, "demo": demo, "overall": production | demo}


def collect(modules, assemblies):
    # Count each line and branch once, including DemoCommand shared by two apps.
    files = defaultdict(lambda: ({}, {}))
    for assembly in assemblies:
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
    return files


def scope(path):
    if path.startswith("src/"):
        return "Client"
    if path.startswith("demos/shared/aca/Bridge/") or path == "demos/shared/aca/private-networking/relay.cs":
        return "Demo transport"
    return "Demo controller"


def ratio(hit, total):
    return f"{100 * hit / total:.1f}% ({hit}/{total})" if total else "—"


def annotated_source(path, lines, branches):
    yield (f"<details><summary>{escape(path)} · {ratio(sum(lines.values()), len(lines))} lines"
           f" · {ratio(sum(branches.values()), len(branches))} branches</summary><pre>")
    by_line = defaultdict(list)
    for key, hit in branches.items():
        by_line[key[0]].append(hit)
    for i, text in enumerate(Path(path).read_text().splitlines(), 1):
        points = by_line[i]
        marker = f"{sum(points)}/{len(points)}" if points else ""
        style = "miss" if lines.get(i) is False else "partial" if not all(points) else "hit" if i in lines else ""
        yield f'<span class="{style}">{i:4} {marker:>6}   {escape(text)}</span>'
    yield "</pre></details>"


def report(output, modules, name):
    title = f"{name.title()} C# coverage"
    missing = sorted(a for a in required[name] if not modules.get(a))
    if missing:
        return f"## {title}\n\nMissing or empty coverage modules: {', '.join(missing)}\n", False

    files = collect(modules, required[name])
    summary = [f"## {title}", "", "| Scope | Lines | Branches | Required | Result |", "|---|---|---|---|---|"]
    html = [f'<!doctype html><html lang="en"><meta charset="utf-8"><title>Remote AHP · {title}</title>', """
<style>body{max-width:1100px;margin:3em auto;font:16px/1.6 system-ui;color:#153247}
table{border-collapse:collapse;width:100%}td,th{text-align:left;border-bottom:1px solid #ccd;padding:8px}
summary{cursor:pointer;padding:6px}pre{overflow:auto;font-size:13px}pre span{display:block}
.hit{background:#e3f7ee}.miss{background:#ffe5df}.partial{background:#fff0c7}</style>
<nav><a href="index.html">Overall</a> · <a href="production.html">Production</a> · <a href="demo.html">Demo</a></nav>""",
            f"<h1>Remote AHP · {title}</h1><table><tr><th>Scope</th><th>Lines</th><th>Branches</th>"
            "<th>Required</th><th>Result</th></tr>"]
    passed = True
    for group, (line_floor, branch_floor) in limits[name].items():
        paths = [p for p in files if group == "Overall" or scope(p) == group]
        goal = f"{line_floor}% lines" + (f", {branch_floor}% branches" if branch_floor else "")
        cells = [group]
        failures = []
        for index, (metric, floor) in enumerate([("lines", line_floor), ("branches", branch_floor)]):
            hit = sum(sum(files[p][index].values()) for p in paths)
            total = sum(len(files[p][index]) for p in paths)
            cells.append(ratio(hit, total))
            if floor and (not total or 100 * hit < floor * total):
                failures.append(metric)
        if failures:
            passed = False
        cells.extend([goal, "Below target for " + " and ".join(failures) if failures else "Passed"])
        summary.append("| " + " | ".join(cells) + " |")
        html.append("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>")

    html.append("""</table><p>Shared source is counted once. Open a file for details.
<span class="hit">Covered</span> · <span class="miss">Missed</span> ·
<span class="partial">Incomplete branch coverage</span>. Branch counts appear before the source.</p>""")
    for path, (lines, branches) in sorted(files.items()):
        html.extend(annotated_source(path, lines, branches))
    filename = "index.html" if name == "overall" else f"{name}.html"
    (output / filename).write_text("".join(html) + "</html>")
    return "\n".join(summary) + "\n", passed


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument("--scope", choices=limits)
args = parser.parse_args()
modules = json.loads((args.output / "coverage.json").read_text())
failed = False
for name in [args.scope] if args.scope else limits:
    summary, passed = report(args.output, modules, name)
    print(summary)
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as log:
            print(summary, file=log)
    if not passed:
        failed = True
raise SystemExit(int(failed))
