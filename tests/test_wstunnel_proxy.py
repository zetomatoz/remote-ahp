"""Offline tests. No external resolvers, identity services or real wstunnel."""
import contextlib
import io
import socket
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest import TestCase, mock

from aca_tunnel.providers import wstunnel as ssh_proxy

HOST = "p8080.env.westus2.azurecontainerapps.io"
IP = "10.203.1.4"
CLIENT = "11111111-2222-3333-4444-555555555555"
ARGS = ["--host", HOST, "--ip", IP]


def answer(addr):
    return socket.AF_INET, socket.SOCK_STREAM, 6, "", (addr, 443)


class ProxyTests(TestCase):
    @mock.patch("aca_tunnel.providers.wstunnel.ingress_token")
    @mock.patch("socket.getaddrinfo")
    def test_fails_before_auth_on_bad_destination(self, dns, token):
        for host, ip, answers in [
            ("bad.example.org", IP, [IP]), ("h\r\n.attacker." + HOST, IP, [IP]),
            (HOST, "127.0.0.1", ["127.0.0.1"]), (HOST, "1.2.3.4", ["1.2.3.4"]),
            (HOST, IP, []), (HOST, IP, [IP, "1.2.3.4"]), (HOST, IP, ["10.203.1.5"]),
        ]:
            dns.return_value = [answer(addr) for addr in answers]
            with self.assertRaisesRegex(SystemExit, "endpoint verification"):
                ssh_proxy.main(["--host", host, "--ip", ip])
        token.assert_not_called()

    @mock.patch("subprocess.check_output", return_value="fake.identity.token\n")
    def test_default_az_does_not_consume_ssh_input(self, az):
        self.assertEqual(ssh_proxy.ingress_token(None), "fake.identity.token")
        cmd = az.call_args.args[0]
        self.assertEqual(cmd[:5], ["az", "account", "get-access-token", "--resource", "https://auth.adcproxy.io"])
        self.assertEqual(az.call_args.kwargs["stdin"], subprocess.DEVNULL)
        self.assertEqual(az.call_args.kwargs["stderr"], subprocess.DEVNULL)

    @mock.patch("subprocess.check_output")
    @mock.patch("http.client.HTTPConnection")
    def test_aci_uses_local_metadata_and_refuses_redirects(self, http, az):
        conn = http.return_value
        response = conn.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"access_token":"fake"}'
        self.assertEqual(ssh_proxy.ingress_token(CLIENT), "fake")
        http.assert_called_once_with("169.254.169.254", timeout=5)
        conn.request.assert_called_once_with(
            "GET", "/metadata/identity/oauth2/token?api-version=2018-02-01&"
            "resource=https%3A%2F%2Fauth.adcproxy.io&client_id=" + CLIENT, headers={"Metadata": "true"})
        response.status = 302
        with self.assertRaises(RuntimeError):
            ssh_proxy.ingress_token(CLIENT)
        self.assertEqual(conn.close.call_count, 2)
        az.assert_not_called()

    @mock.patch("os.execve")
    @mock.patch("aca_tunnel.providers.wstunnel.ingress_token")
    @mock.patch("shutil.which", return_value="/fake/bin/wstunnel")
    @mock.patch("socket.getaddrinfo", return_value=[answer(IP)])
    def test_refuses_malformed_or_user_supplied_token(self, dns, binary, token, execute):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            with self.assertRaises(SystemExit):
                ssh_proxy.main(ARGS + ["--token", "test-secret"])
            token.assert_not_called()
            for bad in ("", None, "test-secret\r\nHost: wrong", "bad token"):
                token.return_value = bad
                with self.assertRaisesRegex(SystemExit, "^ssh_proxy: private WSS setup failed$"):
                    ssh_proxy.main(ARGS)
            token.side_effect = RuntimeError("test-secret")
            with self.assertRaisesRegex(SystemExit, "^ssh_proxy: Entra authentication failed$"):
                ssh_proxy.main(ARGS + ["--identity", CLIENT])
        self.assertNotIn("test-secret", stderr.getvalue())
        token.assert_called_with(CLIENT)
        execute.assert_not_called()

    def test_stdio_and_header_handoff_across_real_exec(self):
        # Substitute a local assertion script for the client. Exercise actual exec
        # and descriptor inheritance without making any network requests.
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "wstunnel"
            binary.write_text(f"""#!{sys.executable} -B
import os, sys, stat
args = sys.argv[1:]
def option(name):
    return args[args.index(name) + 1]
assert "test-secret" not in repr(args)
assert all(k not in os.environ for k in ("HTTP_PROXY", "RUST_LOG", "SSLKEYLOGFILE"))
assert args[0] == "client" and args[-1] == "wss://{IP}:443"
assert args.count("-L") == 1 and option("-L") == "stdio://127.0.0.1:2222"
assert "--tls-verify-certificate" in args and option("--tls-sni-override") == "{HOST}"
assert "--websocket-mask-frame" in args and option("--log-lvl") == "OFF"
assert option("--nb-worker-threads") == "2"
path = option("--http-headers-file")
fd = int(path.split("/")[-1])
assert stat.S_IMODE(os.fstat(fd).st_mode) == 0o600 and os.fstat(fd).st_nlink == 0
with open(path) as headers:
    assert headers.read().splitlines() == ["Host: {HOST}", "Authorization: Bearer test-secret"]
sys.stdout.buffer.write(sys.stdin.buffer.read())
""")
            binary.chmod(0o700)
            payload = bytes(range(256)) * 20
            result = subprocess.run([
                sys.executable, "-B", "-c",
                "from aca_tunnel.providers import wstunnel as ssh_proxy; import sys; ssh_proxy.connect(sys.argv[1], sys.argv[2], sys.argv[3], 'test-secret')",
                str(binary), HOST, IP,
            ], cwd=Path(__file__).resolve().parents[1], env={"HTTP_PROXY": "unused", "RUST_LOG": "trace", "SSLKEYLOGFILE": "unused"},
                input=payload, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout, payload)
            self.assertEqual(result.stderr, b"")
