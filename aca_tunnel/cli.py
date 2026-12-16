"""OpenSSH ProxyCommand for Azure Container Apps Sandboxes."""

import argparse
import re
import subprocess
from types import SimpleNamespace
from uuid import UUID

from .providers import wstunnel


class _CliCredential:
    """Use the selected subscription without interactive input or logging tokens."""

    def __init__(self, subscription):
        self.subscription = subscription

    def get_token(self, scope):
        from .providers.aca import TOKEN_SCOPE

        if scope != TOKEN_SCOPE:
            raise ValueError("Unexpected ACA token scope")
        token = subprocess.check_output(
            ["az", "account", "get-access-token", "--subscription", self.subscription,
             "--resource", TOKEN_SCOPE.removesuffix("/.default"), "--query", "accessToken",
             "-o", "tsv", "--only-show-errors"],
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True, timeout=30,
        ).rstrip("\r\n")
        if not re.fullmatch(r"[-A-Za-z0-9._~+/]+=*", token):
            raise ValueError("Invalid Azure CLI result")
        return SimpleNamespace(token=token)


def _exec(args):
    from .config import Target
    from .transport import run_command

    try:
        target = Target(str(UUID(args.subscription)), args.resource_group, args.sandbox_group, args.region)
        sandbox_id = str(UUID(args.sandbox_id))
    except ValueError:
        raise SystemExit("aca-tunnel: invalid ACA Exec target") from None
    try:
        return run_command(target, sandbox_id, _CliCredential(target.subscription_id),
                           "exec /usr/sbin/sshd -i -e")
    except Exception:
        # Azure and network exceptions may contain sensitive response data.
        raise SystemExit("aca-tunnel: ACA Exec failed. Check the [aca] extra, sign-in and sandbox access.") from None


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="aca-tunnel", description=__doc__, allow_abbrev=False,
        epilog="Use --transport aca-exec --help for exec options. A failed connection never switches transports.",
        add_help=False,
    )
    parser.add_argument("--transport", choices=("wstunnel", "aca-exec"), action="append",
                        help="SSH transport (default: wstunnel)")
    parser.add_argument("--session", action="append", help="logical session name in a private ingress map")
    parser.add_argument("--sessions-file", action="append", help="path to a JSON map with one sandbox per session")
    selection, _ = parser.parse_known_args(argv)
    named = selection.session is not None or selection.sessions_file is not None
    if named and (len(selection.session or []) != 1 or len(selection.sessions_file or []) != 1):
        parser.error("supply exactly one --session and one --sessions-file")
    if selection.transport != ["aca-exec"]:
        parser.usage = ("%(prog)s [--transport wstunnel] [--identity UUID] "
                        "(--session NAME --sessions-file PATH | --host HOST --ip IP)")
    parser.add_argument("-h", "--help", action="help", help="show help for the selected transport")
    if selection.transport and len(selection.transport) != 1:
        parser.error("choose one transport")
    if selection.transport == ["aca-exec"]:
        if named:
            parser.error("named sessions use private wstunnel ingress")
        for name in ("subscription", "resource-group", "sandbox-group", "region", "sandbox-id"):
            parser.add_argument("--" + name, required=True)
    elif named:
        parser.add_argument("--identity", help="managed identity client UUID, otherwise use Azure CLI")
    else:
        wstunnel.add_arguments(parser)
    args, unknown = parser.parse_known_args(argv)
    if unknown:
        parser.error("unexpected arguments for the selected transport")
    if args.transport == ["aca-exec"]:
        return _exec(args)
    if named:
        from .sessions import resolve
        host, ip = resolve(args.sessions_file[0], args.session[0])
        return wstunnel.run(host, ip, args.identity)
    return wstunnel.run(args.host, args.ip, args.identity)
