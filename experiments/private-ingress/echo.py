"""Echo only. --sandbox requires an ACA port already restricted by Entra.

No application authentication, forwarding, persistence or frame logging.
Only unfragmented messages up to 64 KiB are supported.
"""
import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
LIMIT = 65536


def frame(opcode, data):
    n = len(data)
    if n < 126:
        length = bytes([n])
    elif n <= 65535:
        length = b"\x7e" + n.to_bytes(2, "big")
    else:
        length = b"\x7f" + n.to_bytes(8, "big")
    return bytes([0x80 | opcode]) + length + data


class Echo(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 180

    def log_message(self, *args):
        pass

    def send_error(self, code, *args, **kwargs):
        self.close_connection = True
        self.send_response_only(code)
        self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()

    def do_GET(self):
        self.close_connection = True
        if self.path != "/echo":
            return self.send_error(404)
        key = self.headers.get("Sec-WebSocket-Key", "")
        try:
            valid_key = len(base64.b64decode(key, validate=True)) == 16
        except ValueError:
            valid_key = False
        options = {s.strip().lower() for s in self.headers.get("Connection", "").split(",")}
        if (not valid_key or self.request_version != "HTTP/1.1" or not self.headers.get("Host")
                or len(self.headers.get_all("Sec-WebSocket-Key", [])) != 1
                or self.headers.get("Sec-WebSocket-Version") != "13"
                or self.headers.get("Upgrade", "").lower() != "websocket"
                or "upgrade" not in options
                or self.headers.get("Content-Length", "0") != "0" or "Transfer-Encoding" in self.headers):
            return self.send_error(400)
        accept = hashlib.sha1(key.encode("ascii") + GUID).digest()
        self.send_response_only(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", base64.b64encode(accept).decode("ascii"))
        self.end_headers()
        try:
            self.exchange()
        except (EOFError, OSError):
            pass

    def read_exact(self, size):
        data = self.rfile.read(size)
        if len(data) != size:
            raise EOFError
        return data

    def close_with(self, code):
        self.wfile.write(frame(8, code.to_bytes(2, "big")))

    def exchange(self):
        while True:
            first, second = self.read_exact(2)
            op, size = first & 15, second & 127
            if (first & 0xF0 != 0x80 or not second & 0x80 or op not in (1, 2, 8, 9, 10)
                    or (op >= 8 and size > 125)):
                return self.close_with(1002)
            if size >= 126:
                width = 2 if size == 126 else 8
                size = int.from_bytes(self.read_exact(width), "big")
                if size < (126 if width == 2 else 65536) or size >= 1 << 63:
                    return self.close_with(1002)
            if size > LIMIT:
                return self.close_with(1009)
            mask = self.read_exact(4)
            data = bytes(c ^ mask[i % 4] for i, c in enumerate(self.read_exact(size)))
            if op == 8 and data:
                code = int.from_bytes(data[:2], "big")
                if not (1000 <= code <= 1014 and code not in (1004, 1005, 1006)
                        or 3000 <= code <= 4999):
                    return self.close_with(1002)
            if op in (1, 8):
                try:
                    (data[2:] if op == 8 else data).decode("utf-8")
                except UnicodeDecodeError:
                    return self.close_with(1007)
            if op != 10:
                self.wfile.write(frame(10 if op == 9 else op, data))
            if op == 8:
                return


def make_server(*, sandbox=False, port=8080):
    return ThreadingHTTPServer(("0.0.0.0" if sandbox else "127.0.0.1", port), Echo)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--sandbox", action="store_true",
                        help="Bind 0.0.0.0:8080 only behind Entra-protected ACA ingress")
    with make_server(sandbox=parser.parse_args().sandbox) as server:
        server.serve_forever()
