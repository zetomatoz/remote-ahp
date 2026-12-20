"""OpenSSH ProxyCommand for the private, Entra-protected sandbox port (wstunnel 11.1.0)."""
import argparse
import http.client
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import urlencode
from uuid import UUID

AUDIENCE = "https://auth.adcproxy.io"
LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"


def check_destination(host, ip):
    if len(host) > 253 or not re.fullmatch(rf"({LABEL}\.){{2,}}azurecontainerapps\.io", host):
        raise ValueError("expected a sandbox ingress FQDN")
    address = ipaddress.IPv4Address(ip)
    if not any(address in ipaddress.ip_network(net)
               for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
        raise ValueError("expected an RFC1918 private endpoint")
    answers = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if {answer[4][0] for answer in answers} != {ip}:
        raise ValueError("private DNS mismatch")


def ingress_token(identity):
    if identity is None:
        return subprocess.check_output(
            ["az", "account", "get-access-token", "--resource", AUDIENCE,
             "--query", "accessToken", "-o", "tsv", "--only-show-errors"],
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30, text=True,
        ).rstrip("\r\n")

    query = urlencode({"api-version": "2018-02-01", "resource": AUDIENCE,
                       "client_id": str(UUID(identity))})
    conn = http.client.HTTPConnection("169.254.169.254", timeout=5)
    try:
        conn.request("GET", "/metadata/identity/oauth2/token?" + query, headers={"Metadata": "true"})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError("managed identity unavailable")
        return json.loads(response.read(65536))["access_token"]
    finally:
        conn.close()


def connect(binary, host, ip, token):
    if not isinstance(token, str) or not re.fullmatch(r"[-A-Za-z0-9._~+/]+=*", token):
        raise ValueError("invalid bearer value")

    # One anonymous mode-0600 file. No token in arguments, environment or a named
    # file left behind if OpenSSH kills its proxy. Only this descriptor is passed.
    with tempfile.TemporaryFile() as headers:
        headers.write(f"Host: {host}\nAuthorization: Bearer {token}\n".encode("ascii"))
        headers.seek(0)
        fd = headers.fileno()
        path = f"/dev/fd/{fd}"
        if not os.path.exists(path):
            raise RuntimeError("file descriptor path unavailable")
        os.set_inheritable(fd, True)
        # Pin TCP to the checked IP, verify TLS against the ingress hostname, and
        # discard inherited proxy, debugging and TLS key logging configuration.
        os.execve(binary, [
            binary, "client", "--log-lvl", "OFF", "--websocket-mask-frame",
            "--nb-worker-threads", "2",
            "--tls-verify-certificate", "--tls-sni-override", host,
            "--http-headers-file", path, "--connection-retry-max-backoff", "10s",
            "-L", "stdio://127.0.0.1:2222", f"wss://{ip}:443",
        ], {})


def add_arguments(parser, *, required=True):
    parser.add_argument("--host", required=required, help="FQDN from ingress.py")
    parser.add_argument("--ip", required=required, help="expected private endpoint IPv4 address")
    parser.add_argument("--identity", help="ACI managed identity client UUID. Omit for local Azure CLI")


def main(argv=None):
    # Also embedded as a standalone stdlib script in the private client Bicep.
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    add_arguments(parser)
    args, unknown = parser.parse_known_args(argv)
    if unknown:
        parser.error("unexpected arguments")
    return run(args.host, args.ip, args.identity)


def run(host, ip, identity=None):
    """Replace the current process with a verified private WSS connection."""
    stage = "private endpoint verification"
    try:
        check_destination(host, ip)
        binary = shutil.which("wstunnel") or shutil.which(os.path.expanduser("~/.local/bin/wstunnel"))
        if not binary:
            raise SystemExit("ssh_proxy: wstunnel 11.1.0 is required")
        stage = "Entra authentication"
        token = ingress_token(identity)
        stage = "private WSS setup"
        connect(binary, host, ip, token)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError,
            subprocess.SubprocessError, http.client.HTTPException):
        # Credential providers and malformed responses can contain sensitive text.
        raise SystemExit(f"ssh_proxy: {stage} failed") from None


if __name__ == "__main__":
    main()
