"""One-time, Entra-gated delivery of the public, hash-pinned Linux archive."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import shutil
import time

ROOT = Path(__file__).resolve().parent
ARCHIVE = ROOT / "wstunnel.tar.gz"


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/client.tar.gz":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(ARCHIVE.stat().st_size))
        self.end_headers()
        with ARCHIVE.open("rb") as source:
            shutil.copyfileobj(source, self.wfile)
        self.wfile.flush()
        self.server.done = True

    def log_message(self, *args):
        pass


def start():
    with HTTPServer(("0.0.0.0", 8080), Handler) as server:
        server.timeout = 5
        server.done = False
        deadline = time.monotonic() + 300
        while not server.done and time.monotonic() < deadline:
            server.handle_request()
        if not server.done:
            raise SystemExit("No authenticated client received the archive")
    os.execve(str(ROOT / "wstunnel"), [
        "wstunnel", "server", "--websocket-mask-frame", "--log-lvl", "WARN", "--restrict-config",
        str(ROOT / "restrictions.yaml"), "ws://0.0.0.0:8080",
    ], {})


if __name__ == "__main__":
    start()
