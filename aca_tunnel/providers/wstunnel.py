"""OpenSSH ProxyCommand for the private, Entra-protected sandbox port (wstunnel 11.1.0)."""
import argparse
import http.client
import os
import shutil
import subprocess
import tempfile

from aca_tunnel.ingress import check_destination, ingress_token, validate_bearer


def connect(binary, host, ip, token):
    validate_bearer(token)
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
    # The private client Bicep embeds this script and the shared ingress module.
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
