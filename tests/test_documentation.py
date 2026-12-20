"""Keep session examples, CLI options and SVG diagrams consistent without cloud access."""
import json
from pathlib import Path
import re
import shlex
from unittest.mock import patch
import xml.etree.ElementTree as ET

from aca_tunnel import cli

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
SVG = "{http://www.w3.org/2000/svg}"


def test_diagrams_are_accessible_and_linked():
    images = set()
    for page in [ROOT / "README.md", *DOCS.glob("*.md"), *(ROOT / "experiments/private-ingress").glob("*.md")]:
        for alt, href in re.findall(r"!\[([^]]*)\]\(([^)]+\.svg)\)", page.read_text(encoding="utf-8")):
            path = (page.parent / href).resolve()
            assert alt and path.is_file(), (page, href)
            images.add(path)
    assert images == set(DOCS.glob("*.svg"))
    for path in images:
        root = ET.parse(path).getroot()
        assert root.tag == SVG + "svg" and root.get("role") == "img"
        for name in ["title", "desc"]:
            node = root.find(SVG + name)
            assert node is not None and node.text and node.get("id") in root.attrib["aria-labelledby"].split()


def test_connection_guide_matches_the_map_and_diagram(tmp_path):
    instructions = (DOCS / "connect.md").read_text(encoding="utf-8")
    guide = (DOCS / "sessions.md").read_text(encoding="utf-8")
    example = guide.split("```json\n", 1)[1].split("```", 1)[0]
    sessions = json.loads(example)
    config = tmp_path / "sessions.json"
    config.write_text(example, encoding="utf-8")
    diagram = set(ET.parse(DOCS / "agent-session.svg").getroot().itertext())
    aliases = re.findall(r"^Host (\S+)\n(?:(?!Host ).)*?ProxyCommand ([^\n]+)", instructions, re.M | re.S)
    sshd = (ROOT / "experiments/private-ingress/dev-sshd_config").read_text(encoding="utf-8")
    users = re.findall(r"^    User (\S+)$", instructions, re.M)
    assert len(users) == len(aliases)
    assert all(f"AllowUsers {user}" in sshd.splitlines() for user in users)
    shown = set()
    for alias, command in aliases:
        args = shlex.split(command)[1:]
        if "--session" not in args:
            continue
        name = args[args.index("--session") + 1]
        assert alias in diagram and name in diagram
        args[args.index("--sessions-file") + 1] = str(config)
        with patch.object(cli.wstunnel, "run", return_value=0) as run:
            assert cli.main(args) == 0
            run.assert_called_once_with(sessions[name]["host"], sessions[name]["ip"], None)
        shown.add(name)
    assert shown == set(sessions)


def test_local_documentation_links():
    pages = [ROOT / "README.md", *DOCS.glob("*.md"), *(ROOT / "experiments/private-ingress").glob("*.md")]
    for page in pages:
        for href in re.findall(r"\]\(([^)\s]+)\)", page.read_text(encoding="utf-8")):
            path = href.partition("#")[0]
            if path and "://" not in path and not path.startswith("mailto:"):
                assert (page.parent / path).exists(), (page, href)
