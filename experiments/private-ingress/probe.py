"""Private client for an Entra-gated sandbox echo port. No proxies or redirects."""
import argparse
import base64
import hashlib
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import subprocess
import time
from urllib.parse import urlencode, urlsplit

AUDIENCE = "https://auth.adcproxy.io"
GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def token(client_id):
    if not client_id:
        return subprocess.check_output([
            "az", "account", "get-access-token", "--resource", AUDIENCE,
            "--query", "accessToken", "-o", "tsv", "--only-show-errors"
        ], text=True).strip()
    query = urlencode({"api-version": "2018-02-01", "resource": AUDIENCE, "client_id": client_id})
    for attempt in range(5):
        try:
            conn = http.client.HTTPConnection("169.254.169.254", timeout=5)
            conn.request("GET", "/metadata/identity/oauth2/token?" + query, headers={"Metadata": "true"})
            response = conn.getresponse()
            if response.status == 200:
                return json.loads(response.read())["access_token"]
            print("Identity service status", response.status, flush=True)
        except OSError as exc:
            print("Identity service", type(exc).__name__, flush=True)
        finally:
            conn.close()
        time.sleep(2 ** attempt)
    raise RuntimeError("Private client could not obtain the ingress token")


def private_target(host, ip):
    check(re.fullmatch(r"[a-z0-9.-]+\.azurecontainerapps\.io", host), "Unexpected sandbox FQDN")
    check(any(ipaddress.IPv4Address(ip) in ipaddress.ip_network(block)
              for block in ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]), "Expected RFC1918 endpoint")
    addresses = {r[4][0] for r in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
    check(addresses == {ip}, "DNS does not resolve exclusively to the intended private endpoint")
    print("PASS DNS matches expected private endpoint", flush=True)


def frame(op, data):
    mask = os.urandom(4)
    size = len(data)
    length = bytes([0x80 + size]) if size < 126 else b"\xfe" + size.to_bytes(2, "big")
    return bytes([0x80 + op]) + length + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data))


def expect(stream, opcode, data):
    head = stream.read(2)
    check(len(head) == 2 and head[0] == 128 + opcode and head[1] < 128, "Wrong frame or early close")
    length = head[1]
    if length >= 126:
        length = int.from_bytes(stream.read(2 if length == 126 else 8), "big")
    check(length == len(data) and stream.read(length) == data, "Echo payload mismatch")


def upgrade(sock, stream, host, bearer, path="/echo"):
    key = base64.b64encode(os.urandom(16))
    auth = f"Authorization: Bearer {bearer}\r\n" if bearer else ""
    request = (f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key.decode()}\r\nSec-WebSocket-Version: 13\r\n{auth}\r\n")
    sock.sendall(request.encode("ascii"))
    status = int(stream.readline(1024).split()[1])
    headers = http.client.parse_headers(stream)
    print("Upgrade status", status, flush=True)
    if status == 101:
        check(headers.get("Upgrade", "").lower() == "websocket", "Wrong upgrade protocol")
        check(headers.get("Sec-WebSocket-Accept") == base64.b64encode(hashlib.sha1(key + GUID).digest()).decode(),
              "Wrong handshake response")
    return status, headers


def exchange(sock, stream, idle):
    payload = bytes(range(256)) * 64
    for _ in range(64):
        sock.sendall(frame(2, payload))
        expect(stream, 2, payload)
    print("PASS 1 MiB binary round trip", flush=True)
    if idle:
        time.sleep(idle)
    ping = os.urandom(16)
    sock.sendall(frame(9, ping) + frame(2, ping))
    expect(stream, 10, ping)
    expect(stream, 2, ping)
    print("PASS ping and echo after", idle, "idle seconds", flush=True)
    sock.sendall(frame(8, b"\x03\xe8"))
    expect(stream, 8, b"\x03\xe8")


def run(args):
    private_target(args.host, args.ip)
    context = ssl.create_default_context()
    context.set_alpn_protocols(["http/1.1"])
    for mode in ["anonymous", "invalid", "authorized", "reconnect"]:
        print(mode, flush=True)
        bearer = {"anonymous": None, "invalid": "invalid-probe-token"}.get(mode)
        if mode in ("authorized", "reconnect"):
            bearer = token(args.identity_client)
            check(bearer and not any(c.isspace() for c in bearer), "Invalid client credential")
        with socket.create_connection((args.ip, 443), timeout=15) as raw, \
                context.wrap_socket(raw, server_hostname=args.host) as sock, sock.makefile("rb") as stream:
            status, headers = upgrade(sock, stream, args.host, bearer)
            if mode in ("anonymous", "invalid"):
                location = urlsplit(headers.get("Location", ""))
                challenge = (status in (302, 303, 307, 308) and location.scheme == "https"
                             and location.hostname in ("login.microsoftonline.com", "auth.adcproxy.io"))
                check(status in (401, 403) or challenge, "Denial unverified, stopping before authorized trial")
            else:
                check(status == 101, "Authenticated WebSocket upgrade failed")
                exchange(sock, stream, args.idle if mode == "authorized" else 0)
    print("PASS authenticated private WebSocket and reconnect", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True)
    parser.add_argument("--ip", required=True)
    parser.add_argument("--identity-client", help="Optional managed identity client ID. Default uses Azure CLI")
    parser.add_argument("--idle", type=int, default=65)
    run(parser.parse_args())
