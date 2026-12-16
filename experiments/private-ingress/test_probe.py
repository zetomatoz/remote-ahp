import socket
import threading
from unittest import TestCase, mock

from echo import make_server
from probe import exchange, private_target, upgrade


class PrivateProbeTests(TestCase):
    def test_dns_pins_only_the_expected_private_address(self):
        host = "port.env.westus2.azurecontainerapps.io"
        ip = "10.203.1.4"

        def answer(address):
            return socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443)

        with mock.patch("socket.getaddrinfo", return_value=[answer(ip)]) as resolve:
            private_target(host, ip)
            for bad_host, bad_ip in [("wrong.invalid", ip), (host, "1.1.1.1"), (host, "10.203.1.5")]:
                with self.assertRaises(RuntimeError):
                    private_target(bad_host, bad_ip)
            resolve.return_value = [answer(ip), answer("1.1.1.1")]
            with self.assertRaises(RuntimeError):
                private_target(host, ip)

    def test_live_loopback_handshake_and_binary_exchange(self):
        with make_server(port=0) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                with socket.create_connection(server.server_address, timeout=5) as sock, sock.makefile("rb") as f:
                    status, _ = upgrade(sock, f, "localhost", None)
                    self.assertEqual(status, 101)
                    exchange(sock, f, 0)
            finally:
                server.shutdown()
