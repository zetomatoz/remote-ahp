"""No cloud resources, keys or sockets are needed for these checks."""
import base64
import sys
import unittest
from unittest.mock import Mock, patch

if sys.platform == "darwin":
    import mac_proxy


@unittest.skipUnless(sys.platform == "darwin", "Mac-only transport")
class MacProxyTests(unittest.TestCase):
    def test_fragmented_and_coalesced_download(self):
        raw = bytes(range(256)) * 2048
        encoded = b"".join(str(n).encode() + b":" + base64.b64encode(raw[i:i+1024]) + b"\n"
                           for n, i in enumerate(range(0, len(raw), 1024)))
        chunks = [b"startup\nACA_R", b"EADY\n" + encoded[:4]]
        chunks.extend(encoded[i:i+3497] for i in range(4, len(encoded), 3497))
        received = bytearray()

        def partial_write(fd, data):
            self.assertEqual(fd, 1)
            received.extend(data[:97])
            return min(len(data), 97)

        ws = Mock()
        with patch.object(mac_proxy, "receive", side_effect=[*chunks, None]), \
                patch.object(mac_proxy.os, "write", new=partial_write):
            mac_proxy.download(ws, mac_proxy.wait_ready(ws))
        self.assertEqual(received, raw)

    def test_fail_closed_on_corrupt_packets(self):
        for packet in (b"0\n", b"0:\n", b"0:!\n", b"1:YQ==\n", b"0:YQ==\n0:YQ==\n",
                       b"0:YQ==\n2:YQ==\n", b"0:YQ==", b"0:" + b"A" * 1368 + b"\n"):
            with self.subTest(packet=packet[:20]), patch.object(mac_proxy, "receive", return_value=None), \
                    patch.object(mac_proxy.os, "write", return_value=1), self.assertRaises(ValueError):
                mac_proxy.download(None, packet)

    def test_reject_wrong_destination_before_sending_password(self):
        host = "trial.eastus2.atlas.cloudapp.azure.com"
        uri = f"wss://{host}:19390/execstream/sessionId/example"
        self.assertEqual(mac_proxy.endpoint(uri), host)
        for change in (uri.replace("wss:", "ws:"), uri.replace(host, host + ".invalid"),
                       uri.replace(host, "someone@" + host), uri.replace("19390", "443"),
                       uri.replace("/execstream/", "/invalid/"), uri + "#fragment"):
            with self.subTest(change=change), self.assertRaises(SystemExit):
                mac_proxy.endpoint(change)
