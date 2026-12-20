"""Shared checks for private ACA ingress and its Entra bearer."""

import http.client
import ipaddress
import json
import re
import socket
import subprocess
from urllib.parse import urlencode
from uuid import UUID

AUDIENCE = "https://auth.adcproxy.io"
LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"


def check_destination(host, ip):
    if len(host) > 253 or not re.fullmatch(rf"({LABEL}\.){{2,}}azurecontainerapps\.io", host):
        raise ValueError("expected a sandbox ingress FQDN")
    address = ipaddress.IPv4Address(ip)
    if not any(
        address in ipaddress.ip_network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    ):
        raise ValueError("expected an RFC1918 private endpoint")
    answers = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if {answer[4][0] for answer in answers} != {ip}:
        raise ValueError("private DNS mismatch")


def ingress_token(identity):
    if identity is None:
        return subprocess.check_output(
            [
                "az",
                "account",
                "get-access-token",
                "--resource",
                AUDIENCE,
                "--query",
                "accessToken",
                "-o",
                "tsv",
                "--only-show-errors",
            ],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=30,
            text=True,
        ).rstrip("\r\n")

    query = urlencode({"api-version": "2018-02-01", "resource": AUDIENCE, "client_id": str(UUID(identity))})
    conn = http.client.HTTPConnection("169.254.169.254", timeout=5)
    try:
        conn.request("GET", "/metadata/identity/oauth2/token?" + query, headers={"Metadata": "true"})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError("managed identity unavailable")
        return json.loads(response.read(65536))["access_token"]
    finally:
        conn.close()


def validate_bearer(token):
    if not isinstance(token, str) or not re.fullmatch(r"[-A-Za-z0-9._~+/]+=*", token):
        raise ValueError("invalid bearer value")
