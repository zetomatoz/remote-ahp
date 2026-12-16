"""Disposable ACI ssh client. Private key stays in client memory or its temporary filesystem."""
import argparse
import hashlib
import http.client
import io
import os
from pathlib import Path
import select
import shlex
import shutil
import socket
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time

from probe import check, private_target, token, upgrade

SHA = "512edf4e7bb64fc133522220123514868fae75b5bae4124b53e396787276aa23"


def tls(args):
    raw = socket.create_connection((args.ip, 443), timeout=25)
    return ssl.create_default_context().wrap_socket(raw, server_hostname=args.host)


def fetch(args):
    for _ in range(90):
        try:
            bearer = token(args.identity)
            with tls(args) as sock:
                sock.sendall((f"GET /client.tar.gz HTTP/1.1\r\nHost: {args.host}\r\n"
                              f"Authorization: Bearer {bearer}\r\nConnection: close\r\n\r\n").encode("ascii"))
                resp = http.client.HTTPResponse(sock)
                resp.begin()
                if resp.status == 200:
                    data = resp.read(8 * 1024 * 1024)
                    check(hashlib.sha256(data).hexdigest() == SHA, "Untrusted archive")
                    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
                        Path("wstunnel").write_bytes(archive.extractfile("wstunnel").read())
                    Path("wstunnel").chmod(0o700)
                    return
                if resp.status in (401, 403):
                    raise RuntimeError("Identity denied")
        except (TimeoutError, ConnectionError, http.client.RemoteDisconnected):
            pass
        time.sleep(4)
    raise RuntimeError("Bootstrap timed out")


def binary_round_trip(cmd, size=1024 * 1024, timeout=150):
    """Bound outstanding writes on the stdio proxy. Check every byte before sending more."""
    deadline = time.monotonic() + timeout
    def left():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("SSH binary exchange deadline exceeded")
        return remaining

    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as child:
        try:
            os.set_blocking(child.stdin.fileno(), False)
            for offset in range(0, size, 16384):
                block = os.urandom(min(16384, size - offset))
                pending = memoryview(block)
                while pending:
                    if not select.select([], [child.stdin], [], left())[1]:
                        raise TimeoutError("SSH input stalled")
                    sent = child.stdin.write(pending)
                    if sent:
                        pending = pending[sent:]
                echo = bytearray()
                while len(echo) < len(block):
                    if not select.select([child.stdout], [], [], left())[0]:
                        raise TimeoutError("SSH echo stalled")
                    part = child.stdout.read(len(block) - len(echo))
                    check(part, "Early EOF in SSH echo")
                    echo.extend(part)
                check(block == echo, "SSH binary corruption")
            trailing, _ = child.communicate(timeout=left())
            check(not trailing and child.returncode == 0, "Unexpected output or SSH status")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)


def run(args):
    private_target(args.host, args.ip)
    check(shutil.which('ssh') and shutil.which('ssh-keygen'), "Missing OpenSSH client")
    os.environ["PATH"] = os.getcwd() + ":" + os.environ["PATH"]
    for key in ("probe", "wrong"):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", key, "-f", key], check=True)
    print("CLIENT_KEY", Path("probe.pub").read_text().strip(), flush=True)
    Path("known_hosts").write_text("aca-private " + args.host_key + "\n")
    fetch(args)
    subprocess.run(["wstunnel", "--version"], check=True)
    time.sleep(3)
    for bearer in [None, "invalid-probe-token"]:
        with tls(args) as sock, sock.makefile("rb") as stream:
            code, _ = upgrade(sock, stream, args.host, bearer, path="/v1/events")
            check(code in (401, 403), "Ingress did not deny the unauthorized request")
    print("PASS denied anonymous and invalid bearer", flush=True)
    proxy = shlex.join([sys.executable, "/tmp/ssh_proxy.py", "--host", args.host, "--ip", args.ip,
                        "--identity", args.identity])
    for key, action in [("wrong", "identity"), ("probe", "identity"), ("probe", "build"), ("probe", "binary")]:
        cmd = ["ssh", "-F", "/dev/null", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
               "-o", "StrictHostKeyChecking=yes", "-o", "GlobalKnownHostsFile=/dev/null",
               "-o", "UserKnownHostsFile=known_hosts", "-o", "HostKeyAlias=aca-private",
               "-o", "ConnectTimeout=25", "-o", "ProxyCommand=" + proxy,
               "-i", key, "-T", "acaprobe@aca-private", action]
        if action == "binary":
            binary_round_trip(cmd)
            print("PASS 1 MiB SSH binary echo, 16 KiB exchanges", flush=True)
            # A separate connection repeats the original, unpaced duplex test.
            payload = os.urandom(1024 * 1024)
            try:
                burst = subprocess.run(cmd, input=payload, capture_output=True, timeout=45)
            except subprocess.TimeoutExpired:
                raise RuntimeError("Unpaced SSH burst stalled") from None
            check(burst.returncode == 0 and burst.stdout == payload, "Unpaced SSH echo failed")
            print("PASS 1 MiB SSH binary echo, unpaced", flush=True)
            continue
        p = subprocess.run(cmd, input=b"", capture_output=True, timeout=150)
        if key == "wrong":
            if p.returncode == 255 and b"Permission denied (publickey)" in p.stderr:
                print("PASS SSH denied wrong key after Entra", flush=True)
                continue
            raise RuntimeError("Wrong key test failed: " + p.stderr.decode(errors="replace")[-550:])
        if p.returncode:
            print(p.stderr.decode(errors="replace")[-1000:], flush=True)
            raise RuntimeError("SSH command failed: " + action)
        print(p.stdout.decode()[-1400:], flush=True)
        marker = b"acaprobe" if action == "identity" else b"PASS loopback authorized 200"
        check(marker in p.stdout, "Remote result missing")
    print("PASS authenticated private SSH and .NET", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for option in ("host", "ip", "identity", "host-key"):
        parser.add_argument("--" + option, required=True)
    with tempfile.TemporaryDirectory() as td:
        os.chdir(td)
        run(parser.parse_args())
