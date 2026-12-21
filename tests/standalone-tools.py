"""Run the Linux ACI adapter against loopback and test CLI terminal guards."""
import base64
import os
import pty
import signal
import socket
import subprocess
import sys

client, relay = sys.argv[1:]
signal.alarm(45)
master, tty = pty.openpty()
try:
    for option, message in [("--stdio", b"arguments or session map"), ("--vscode", b"Agent Host credential")]:
        result = subprocess.run([client, "connect", "ws://127.0.0.1", "--auth", "token", option],
                                stdin=tty, stdout=tty, stderr=subprocess.PIPE, timeout=10)
        assert result.returncode == 1 and message in result.stderr
finally:
    os.close(master)
    os.close(tty)

env = dict(os.environ, HOST="127.0.0.1", IP="127.0.0.2")
assert subprocess.run(["dotnet", relay], env=env, timeout=10).returncode == 2
if sys.platform != "linux":
    print("Linux /proc relay scenario runs in CI")
    sys.exit(0)

env["IP"] = env["HOST"]
with socket.create_server(("127.0.0.1", 443)) as server:
    server.settimeout(10)
    for bad in [None, b"2:YQ==\n", b"0:" + b"A" * 1500 + b"\n"]:
        with subprocess.Popen(["bash", "-c", 'exec dotnet "$1" 3<&0 4>&1', "relay", relay],
                              env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as process:
            try:
                with server.accept()[0] as connection:
                    connection.settimeout(10)
                    assert process.stdout.readline() == b"READY 127.0.0.1 127.0.0.1\n"
                    if bad:
                        process.stdin.write(bad)
                        process.stdin.flush()
                        assert process.wait(timeout=10) != 0
                        assert b"InvalidDataException" in process.stderr.read()
                    else:
                        for seq, data in enumerate([b"hello", b"world"]):
                            process.stdin.write(str(seq).encode() + b":" + base64.b64encode(data) + b" \n")
                            process.stdin.flush()
                            assert connection.recv(len(data), socket.MSG_WAITALL) == data
                        payload = bytes(range(256)) * 4
                        connection.sendall(payload)
                        received = bytearray()
                        index = 0
                        while len(received) < len(payload):
                            seq, line = process.stdout.readline().strip().split(b":", 1)
                            assert int(seq) == index
                            chunk = base64.b64decode(line, validate=True)
                            assert 0 < len(chunk) <= 768
                            received.extend(chunk)
                            index += 1
                        assert received == payload
                        connection.shutdown(socket.SHUT_WR)
                        assert process.wait(timeout=10) == 0
            finally:
                if process.poll() is None:
                    process.kill()
print("PASS terminal guards and standalone Linux relay")
