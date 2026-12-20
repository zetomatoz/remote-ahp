#!/usr/bin/env python3
"""Single-purpose ACI helper for one preconfigured private Foundry destination."""

import base64
import ipaddress
import json
from pathlib import Path
import os
import re
import select
import socket
import time
import tty


def run():
    name, ip = json.loads(Path("/tmp/usage-destination.json").read_text())
    if not re.fullmatch(r'acatask[a-f0-9]{10,12}', name):
        raise ValueError('Wrong test account')
    if ipaddress.ip_address(ip) not in ipaddress.ip_network("10.203.1.0/27"):
        raise ValueError('Wrong endpoint subnet')
    if set(socket.gethostbyname_ex(name + '.services.ai.azure.com')[2]) != {ip}:
        raise ValueError('Private DNS mismatch')
    with socket.create_connection((ip, 443), 15) as sock:
        tty.setraw(0)
        os.write(1, b'ACA_READY\n')
        seq = 0
        stop = time.monotonic() + 150
        while time.monotonic() < stop:
            ready, _, _ = select.select([0, sock], [], [], 70)
            if not ready:
                return
            for src in ready:
                if src == 0:
                    buf = os.read(0, 1024)
                    if not buf:
                        return
                    sock.sendall(buf)
                else:
                    buf = sock.recv(1024)
                    if not buf:
                        return
                    view = memoryview(str(seq).encode() + b':' + base64.b64encode(buf) + b'\n')
                    while view:
                        view = view[os.write(1, view):]
                    seq += 1
                    time.sleep(0.003)


if __name__ == "__main__":
    run()
