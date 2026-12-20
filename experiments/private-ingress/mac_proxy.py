"""OpenSSH ProxyCommand through the public Azure management hop to the private ACI trial."""
import argparse
import base64
import ipaddress
import json
import logging
import os
from pathlib import Path
import queue
import re
import resource
import socket
import ssl
import subprocess
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID

import certifi
import websocket


def task_name(value):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,30}", value):
        raise argparse.ArgumentTypeError("Invalid task")
    return value


MARKER = b"ACA_READY\n"


def require(ok):
    if not ok:
        raise ValueError("unexpected trial configuration or response")


def unique(pairs):
    data = dict(pairs)
    require(len(pairs) == len(data))
    return data


def load_target(path):
    require(path.is_absolute())
    target = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)
    require(set(target) == {"subscription", "rg", "run", "region"})
    sub = str(UUID(target["subscription"]))
    require(target["subscription"].lower() == sub and target["region"] == "eastus2")
    rg = target["rg"]
    require(re.fullmatch(r"[a-zA-Z0-9_()][a-zA-Z0-9_().-]{0,89}", rg) and not rg.endswith("."))
    require(re.fullmatch(r"[0-9a-f]{12}", target["run"]))
    return sub, rg, target["run"]


def azure(*args):
    # The REST response contains a one-use URI and password. Never log it.
    env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")
           and k not in ("SSLKEYLOGFILE", "AZURE_CLI_DISABLE_CONNECTION_VERIFICATION",
                         "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE")}
    env.update(NO_PROXY="*", AZURE_LOGGING_ENABLE_LOG_FILE="false", AZURE_CORE_COLLECT_TELEMETRY="false",
               AZURE_CORE_DISABLE_CONNECTION_VERIFICATION="false", AZURE_CORE_NO_COLOR="true")
    return json.loads(subprocess.check_output(
        ["/opt/homebrew/bin/az", *args, "--only-show-errors", "-o", "json"], stdin=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, env=env, timeout=30))


def verify_group(sub, rg, run):
    account = azure("account", "show", "--query", "{id:id,cloud:environmentName}")
    require(account["id"].lower() == sub and account["cloud"] == "AzureCloud")
    name = "acawss-pair-" + run
    root = f"/subscriptions/{sub}/resourceGroups/{rg}/providers"
    group_id = f"{root}/Microsoft.ContainerInstance/containerGroups/{name}"
    subnet = f"{root}/Microsoft.Network/virtualNetworks/acawss-vnet/subnets/probe"
    group = azure("container", "show", "--subscription", sub, "-g", rg, "-n", name,
                  "--query", "{id:id,location:location,run:tags.acawssRun,ip:ipAddress,"
                  "subnets:subnetIds[].id,containers:containers[].name}")
    require(group["id"].lower() == group_id.lower() and group["location"].lower() == "eastus2")
    require(group["run"] == run and group["containers"] == ["probe"])
    require([s.lower() for s in group["subnets"]] == [subnet.lower()])
    ip = group["ip"]
    if ip is not None:
        require(ip["type"].lower() == "private" and not ip.get("fqdn"))
        if ip.get("ip"):
            require(ipaddress.IPv4Address(ip["ip"]).is_private)
    return group_id


def request_exec(sub, group_id, session):
    url = f"https://management.azure.com{group_id}/containers/probe/exec?api-version=2023-05-01"
    body = {"command": "/tmp/aca-" + task_name(session), "terminalSize": {"cols": 80, "rows": 24}}
    response = azure("rest", "--subscription", sub, "--method", "post", "--url", url,
                     "--body", json.dumps(body), "--resource", "https://management.azure.com/")
    password = response["password"]
    require(isinstance(password, str) and password)
    return response["webSocketUri"], password


def endpoint(uri):
    require(uri.isascii() and all(32 < ord(c) < 127 for c in uri) and "\\" not in uri)
    url = urlsplit(uri)
    host = url.hostname or ""
    allowed = re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.eastus2\.atlas\.cloudapp\.azure\.com", host)
    if not (allowed and url.port == 19390 and url.scheme == "wss"
            and url.netloc.lower() == f"{host}:19390" and not url.fragment
            and url.path.startswith("/execstream/sessionId/") and url.path.split("/")[-1]):
        # Report only known suffixes. Never expose the cluster label, path or query.
        suffix = next((s for s in ("eastus2.atlas.cloudapp.azure.com", "atlas.cloudapp.azure.com",
                                    "management.azurecontainer.io", "azurecontainer.io", "azure.com")
                       if host.endswith("." + s)), "unrecognized")
        raise SystemExit(f"mac_proxy: rejected ACI endpoint (*.{suffix}, port {url.port or 443})")
    return host


def receive(ws):
    opcode, data = ws.recv_data()
    if opcode == websocket.ABNF.OPCODE_CLOSE:
        return None
    require(opcode in (websocket.ABNF.OPCODE_TEXT, websocket.ABNF.OPCODE_BINARY))
    return data if isinstance(data, bytes) else data.encode("utf-8")


def wait_ready(ws):
    deadline = time.monotonic() + 35
    buf = bytearray()
    while True:
        remaining = deadline - time.monotonic()
        require(remaining > 0)
        ws.settimeout(remaining)
        data = receive(ws)
        require(data is not None)
        buf.extend(data)
        pos = buf.find(MARKER)
        if pos >= 0:
            require(pos <= 4096)
            return bytes(buf[pos + len(MARKER):])
        require(len(buf) <= 4096 + len(MARKER))


def download(ws, initial):
    seq = 0
    data = initial
    pending = bytearray()
    while data is not None:
        pending.extend(data)
        while b"\n" in pending:
            line, _, pending = pending.partition(b"\n")
            number, separator, payload = line.partition(b":")
            require(number == str(seq).encode() and separator and len(payload) <= 1368)
            view = memoryview(base64.b64decode(payload, validate=True))
            require(1 <= len(view) <= 1024)
            while view:
                sent = os.write(1, view)
                require(sent > 0)
                view = view[sent:]
            seq += 1
        require(len(pending) < 1400)
        data = receive(ws)
    require(not pending)


def pump(ws, initial):
    # The ACI PTY has no independent half-close. End the proxy when either peer exits.
    done = queue.Queue()

    def upload():
        # Limit bursts into the interactive ACI terminal as on the return path.
        while chunk := os.read(0, 1024):
            ws.send_binary(chunk)
            time.sleep(.003)

    def worker(fn):
        try:
            fn()
        except Exception:
            done.put(False)
        else:
            done.put(True)

    ws.settimeout(None)
    for fn in (lambda: download(ws, initial), upload):
        threading.Thread(target=worker, args=(fn,), daemon=True).start()
    require(done.get())


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--session", required=True, type=task_name)
    parser.add_argument("--target", required=True, type=Path)
    args, unknown = parser.parse_known_args()
    if unknown:
        parser.error("unexpected arguments")

    logging.disable(logging.CRITICAL)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    stage = "target file"
    try:
        sub, rg, run = load_target(args.target)
        stage = "active Azure subscription or private ACI verification"
        group = verify_group(sub, rg, run)
        stage = "ACI exec request"
        uri, password = request_exec(sub, group, args.session)
        stage = "ACI endpoint verification"
        host = endpoint(uri)
        stage = "ACI direct TLS connection"
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cafile=certifi.where())
        with socket.create_connection((host, 19390), timeout=20) as raw, \
                context.wrap_socket(raw, server_hostname=host) as tls:
            stage = "ACI WebSocket upgrade"
            # Supply a verified socket to bypass proxy discovery. Reject redirects
            # before sending the ACI password as the first text frame.
            ws = websocket.create_connection(uri, socket=tls, timeout=20, redirect_limit=0,
                                             enable_multithread=True)
            try:
                require(ws.getstatus() == 101)
                ws.send(password)
                del password, uri
                stage = "ACI raw terminal readiness"
                initial = wait_ready(ws)
                stage = "SSH stream"
                pump(ws, initial)
            finally:
                ws.shutdown()
    except Exception as exc:
        raise SystemExit(f"mac_proxy: {stage} failed ({type(exc).__name__})") from None


if __name__ == "__main__":
    main()
