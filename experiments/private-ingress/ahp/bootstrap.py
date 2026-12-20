"""Unpack the controller's Python sources without installing packages over the network."""

import base64
import json
import lzma
import os
from pathlib import Path
import sys
import tempfile

os.umask(0o077)
os.chdir(tempfile.mkdtemp())
sources = json.loads(lzma.decompress(base64.b64decode("".join(sys.argv[2:]), validate=True)))
for name, text in sources.items():
    path = Path(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError("invalid bundle entry")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)

Path("host.key").write_text(os.environ.pop("AHP_KEY"))
Path("options.json").write_bytes(base64.b64decode(sys.argv[1]))
os.execv(sys.executable, [sys.executable, "-u", "client.py"])
