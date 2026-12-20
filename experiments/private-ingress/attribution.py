"""Experiment A. Mac TLS client for the disposable private Foundry trial.

Only request IDs and usage counters are written, in a private folder outside Git.
The explicitly approved public ACI management hop transports encrypted TLS records.
"""

import argparse
import base64
from contextlib import contextmanager
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import http.client
import json
import os
from pathlib import Path
import re
import resource
import socket
import ssl
import subprocess
import sys
import time
from uuid import uuid4

import certifi

from mac_proxy import azure, load_target, require

HERE = Path(__file__).resolve().parent
MODEL = "gpt-5-nano"
ROUTE = "/openai/v1/responses"
# Same resource audience as the successful managed-identity and user trials.
AUDIENCE = "https://cognitiveservices.azure.com"


def user_token(sub, audience=AUDIENCE):
    require(audience in (AUDIENCE, "https://ai.azure.com"))
    # Compare the expected identity locally. Foundry validates the actual token.
    account = azure("account", "show")
    require(account["id"] == sub and account["user"]["type"] == "user")
    me = azure("ad", "signed-in-user", "show", "--query", "id")
    response = azure("account", "get-access-token", "--subscription", sub, "--resource", audience)
    token = response["accessToken"]
    part = token.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    require(claims["oid"] == me and claims["tid"] == account["tenantId"])
    require(claims["aud"].rstrip("/") == audience and claims.get("scp") and claims["exp"] > time.time() + 240)
    return token


def verify(sub, rg, name):
    require(re.fullmatch(r"acatask[a-f0-9]{10,12}", name))
    scope = ["-g", rg, "-n", name, "--subscription", sub]
    account = azure("cognitiveservices", "account", "show", *scope)
    require(account["tags"]["acaTaskTrial"] == name)
    require(account["properties"]["publicNetworkAccess"] == "Disabled")
    require(account["properties"]["disableLocalAuth"] is True)
    pe = azure("network", "private-endpoint", "show", *scope)
    (link,) = pe["privateLinkServiceConnections"]
    require(link["privateLinkServiceId"].lower() == account["id"].lower())
    require(link["privateLinkServiceConnectionState"]["status"] == "Approved")


@contextmanager
def connection(target, host):
    # The Mac validates Foundry using the public trust store. No trust overrides,
    # CLI bearer arguments, listener on localhost, redirects or HTTP proxy.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_verify_locations(cafile=certifi.where())
    local, peer = socket.socketpair()
    with local, peer:
        cmd = [
            sys.executable,
            "-IB",
            str(HERE / "mac_proxy.py"),
            "--session",
            "usage",
            "--target",
            str(target),
        ]
        proc = subprocess.Popen(cmd, stdin=peer, stdout=peer)
        peer.close()
        try:
            local.settimeout(75)
            with ctx.wrap_socket(local, server_hostname=host) as tls:
                print("Verified Foundry TLS", tls.version(), flush=True)
                yield tls
        finally:
            if proc.poll() is None:
                proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def request(tls, host, token, sample):
    fresh = str(uuid4())
    payload = json.dumps(
        dict(
            model=MODEL,
            input="Return only OK. " + "blue " * sample,
            store=False,
            max_output_tokens=96,
            reasoning={"effort": "minimal"},
        )
    ).encode()
    fields = [
        "POST " + ROUTE + " HTTP/1.1",
        "Host: " + host,
        "Content-Type: application/json",
        "x-ms-client-request-id: " + fresh,
        "Content-Length: " + str(len(payload)),
    ]
    if token:
        fields.append("Authorization: Bearer " + token)
    tls.sendall(("\r\n".join(fields) + "\r\n\r\n").encode() + payload)
    resp = http.client.HTTPResponse(tls)
    resp.begin()
    body = resp.read()
    try:
        data = json.loads(body)
    except ValueError:
        data = {}
    ids = {
        n: resp.getheader(n)
        for n in (
            "apim-request-id",
            "x-request-id",
            "x-ms-request-id",
            "x-ms-client-request-id",
            "x-ms-region",
        )
        if resp.getheader(n)
    }
    when = resp.getheader("date")
    instant = parsedate_to_datetime(when) if when else datetime.now(timezone.utc)
    row = dict(
        status=resp.status,
        time=instant.astimezone(timezone.utc).isoformat(),
        client_id=fresh,
        ids=ids,
        auth="user" if token else "anonymous",
        audience=AUDIENCE if token else None,
    )
    if resp.status == 200:
        usage = data["usage"]
        row.update(
            input=usage["input_tokens"],
            output=usage["output_tokens"],
            total=usage["total_tokens"],
            cached=(usage.get("input_tokens_details") or {}).get("cached_tokens", 0),
            completed=data.get("status") == "completed",
        )
        require(row["input"] + row["output"] == row["total"])
    else:
        err = data.get("error") or {}
        code = str(err.get("code", "unknown")) if isinstance(err, dict) else "unknown"
        row["error"] = code if re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", code) else "unknown"
        msg = str(err).lower()
        # Report only predefined failure hints and the requested data action.
        action = re.search(r"microsoft[.]cognitiveservices/accounts/[a-z0-9/._*-]+/action", msg)
        if action:
            row["data_action"] = action.group(0)
        row["hint"] = [
            s
            for s in (
                "permission",
                "propagat",
                "not yet",
                "denied",
                "role assignment",
                "recently",
                "refresh",
                "access to",
                "missing",
                "principal",
                "audience",
                "forbidden",
                "unauthorized",
                "network",
                "role",
                "action",
                "expired",
                "quota",
            )
            if s in msg
        ]
    return row, resp.will_close


def run(mode):
    folder = Path(os.environ["TRACKDIR"])
    require(
        folder.is_absolute() and folder.stat().st_uid == os.getuid() and not folder.stat().st_mode & 0o077
    )
    target = folder / "bridge.json"
    sub, rg, _ = load_target(target)
    name = os.environ["FOUNDRY"]
    verify(sub, rg, name)
    host = name + ".services.ai.azure.com"
    token = None if mode == "negative" else user_token(sub)
    samples = {"batch": [0, 11, 27], "verify": [6, 17, 33]}.get(mode, [0])
    file = folder / (mode + "-" + str(uuid4()) + ".jsonl")
    with file.open("x") as out:
        while samples:
            with connection(target, host) as tls:
                while samples:
                    row, closed = request(tls, host, token, samples.pop(0))
                    print(json.dumps(row), file=out, flush=True)
                    print(
                        row["time"],
                        row["auth"],
                        row["status"],
                        "headers",
                        list(row["ids"]),
                        {
                            k: row[k]
                            for k in (
                                "input",
                                "output",
                                "total",
                                "cached",
                                "completed",
                                "error",
                                "hint",
                                "data_action",
                            )
                            if k in row
                        },
                        flush=True,
                    )
                    if not token:
                        require(row["status"] in (401, 403))
                    else:
                        require(row["status"] == 200 and row["completed"])
                    if closed:
                        break
                    if samples:
                        time.sleep(2)


if __name__ == "__main__":
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["negative", "single", "batch", "verify"])
    try:
        run(parser.parse_args().mode)
    except Exception as exc:
        # Keep headers, bearer tokens and server error bodies out of terminal logs.
        import traceback

        print(
            "Failure location",
            [(Path(f.filename).name, f.lineno) for f in traceback.extract_tb(exc.__traceback__)[-4:]],
        )
        raise SystemExit("Foundry test stopped: " + type(exc).__name__) from None
