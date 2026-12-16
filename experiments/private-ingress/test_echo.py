"""Local wire tests against an ephemeral loopback socket. No Azure or relay calls."""
import io
import socket
import threading
import unittest
from contextlib import redirect_stderr

from echo import make_server


def masked(op, data):
    size = len(data)
    if size < 126:
        length = bytes([128 + size])
    elif size <= 65535:
        length = b"\xfe" + size.to_bytes(2, "big")
    else:
        length = b"\xff" + size.to_bytes(8, "big")
    mask = b"abcd"
    return bytes([128 + op]) + length + mask + bytes(x ^ mask[i % 4] for i, x in enumerate(data))


class EchoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server = make_server(port=0)
        cls.addClassCleanup(server.server_close)
        cls.address = server.server_address
        assert cls.address[0] == "127.0.0.1"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.shutdown)

    def request(self, path="/echo", headers=""):
        sock = socket.create_connection(self.address, timeout=3)
        self.addCleanup(sock.close)
        stream = sock.makefile("rb")
        self.addCleanup(stream.close)
        sock.sendall(f"GET {path} HTTP/1.1\r\nHost: localhost\r\n{headers}\r\n".encode())
        status = int(stream.readline().split()[1])
        response = b""
        while (line := stream.readline()) not in (b"", b"\r\n"):
            response += line
        return sock, stream, status, response

    def connect(self):
        sock, stream, status, headers = self.request(headers=(
            "Upgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Version: 13\r\n"
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"))
        self.assertEqual(status, 101)
        self.assertIn(b"Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", headers)
        return sock, stream

    def test_http_and_other_paths_rejected_without_logging(self):
        with redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(self.request(headers="Authorization: Bearer fake\r\n")[2], 400)
            self.assertEqual(self.request("/echo?secret=fake")[2], 404)
        self.assertEqual(errors.getvalue(), "")

    def test_frames(self):
        sock, stream = self.connect()
        for size in (0, 125, 126, 65535, 65536):
            data = (bytes(range(256)) * 256)[:size]
            sock.sendall(masked(2, data))
            self.assertEqual(stream.read(1), b"\x82")
            length = stream.read(1)[0]
            if length in (126, 127):
                length = int.from_bytes(stream.read(2 if length == 126 else 8), "big")
            self.assertEqual(length, size)
            self.assertEqual(stream.read(length), data)
        sock.sendall(masked(1, b"hello") + masked(10, b"ignore") + masked(9, b"ping")
                     + masked(8, b"\x03\xe8"))
        self.assertEqual(stream.read(), b"\x81\x05hello\x8a\x04ping\x88\x02\x03\xe8")

    def test_bad_frames_close_without_reading_oversize_body(self):
        for data, code in ((b"\x82\x00", 1002), (b"\x02\x80", 1002), (b"\x89\xfe", 1002),
                           (masked(1, b"\xff"), 1007), (masked(8, b"x"), 1002),
                           (b"\x82\xff" + (65537).to_bytes(8, "big"), 1009)):
            with self.subTest(data=data):
                sock, stream = self.connect()
                sock.sendall(data)
                self.assertEqual(stream.read(), b"\x88\x02" + code.to_bytes(2, "big"))


if __name__ == "__main__":
    unittest.main()
