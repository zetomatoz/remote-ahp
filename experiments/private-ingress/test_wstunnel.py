"""Exercise both real wstunnel processes with loopback listeners and no credentials."""
import select
import shutil
import socket
import subprocess
from threading import Thread
import time
import unittest


@unittest.skipUnless(shutil.which("wstunnel"), "optional real wstunnel binary missing")
class LocalTunnel(unittest.TestCase):
    def test_masked_banner(self):
        with socket.socket() as dest, socket.socket() as reservation:
            dest.bind(("127.0.0.1", 0))
            dest.listen(1)
            dest.settimeout(7)
            port = dest.getsockname()[1]
            reservation.bind(("127.0.0.1", 0))
            ws = "ws://127.0.0.1:" + str(reservation.getsockname()[1])
            reservation.close()
            banner = b"SSH-2.0-acawss-client\r\n"
            received = []

            def serve():
                with dest.accept()[0] as conn:
                    conn.settimeout(4)
                    received.append(conn.makefile("rb").readline(128))
                    conn.sendall(b"SSH-2.0-acawss-response\r\n")

            server = subprocess.Popen([shutil.which("wstunnel"), "server", "--websocket-mask-frame",
                                       "--log-lvl", "OFF", "--restrict-to", f"127.0.0.1:{port}", ws],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env={})
            try:
                time.sleep(0.25)
                thread = Thread(target=serve, daemon=True)
                thread.start()
                client = subprocess.Popen([shutil.which("wstunnel"), "client", "--log-lvl", "OFF",
                                          "--websocket-mask-frame", "--nb-worker-threads", "2", "-L", f"stdio://127.0.0.1:{port}", ws],
                                          stdout=subprocess.PIPE, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL, env={})
                try:
                    client.stdin.write(banner)
                    client.stdin.flush()
                    thread.join(8)
                    self.assertEqual(received, [banner])
                    self.assertTrue(select.select([client.stdout], [], [], 4)[0])
                    self.assertEqual(client.stdout.readline(), b"SSH-2.0-acawss-response\r\n")
                finally:
                    client.kill()
                    client.communicate(timeout=5)
            finally:
                server.kill()
                server.wait(timeout=5)
