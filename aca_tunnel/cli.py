"""Connect to a private ACA Agent Host or explicitly select an SSH ProxyCommand."""

import argparse
from pathlib import Path
import re

from .providers import wstunnel
from .sessions import resolve


class Once(argparse.Action):
    def __call__(self, parser, namespace, values, option_string=None):
        if getattr(namespace, self.dest) is not None:
            parser.error(f"duplicate {option_string}")
        setattr(namespace, self.dest, values)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="aca-tunnel", description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--transport",
        choices=("ahp", "wstunnel"),
        action=Once,
        help="default: ahp. For OpenSSH ProxyCommand select wstunnel explicitly",
    )
    parser.add_argument("--session", action=Once, help="logical session name")
    parser.add_argument("--sessions-file", action=Once, help="path to the private JSON session map")
    parser.add_argument("--host", action=Once, help="sandbox ingress FQDN")
    parser.add_argument("--ip", action=Once, help="expected private endpoint IPv4 address")
    parser.add_argument("--identity", action=Once, help="managed identity client UUID (default: Azure CLI)")
    ahp = parser.add_argument_group("AHP")
    ahp.add_argument("--connection-token-file", action=Once, type=Path, help="private Agent Host token file")
    ahp.add_argument(
        "--profile-dir",
        action=Once,
        type=Path,
        help="new VS Code data directory (default: unique temporary path)",
    )
    ahp.add_argument(
        "--foundry-account", action=Once, help="register the private gpt-5-nano Responses deployment"
    )
    args, unknown = parser.parse_known_args(argv)
    if unknown:
        parser.error("unexpected arguments")
    if args.session is not None or args.sessions_file is not None:
        if args.host is not None or args.ip is not None:
            parser.error("cannot override a named session")
        if not args.session or not args.sessions_file:
            parser.error("supply both --session and --sessions-file")
        host, ip = resolve(args.sessions_file, args.session)
    else:
        if not args.host or not args.ip:
            parser.error("supply a named session or both --host and --ip")
        host, ip = args.host, args.ip
    if args.transport == "wstunnel":
        if any(v is not None for v in (args.connection_token_file, args.profile_dir, args.foundry_account)):
            parser.error("AHP options cannot be used with wstunnel")
        return wstunnel.run(host, ip, args.identity)
    if args.connection_token_file is None:
        parser.error("AHP requires --connection-token-file. For SSH specify --transport wstunnel")
    if args.foundry_account is not None and not re.fullmatch("[a-z][a-z0-9]{2,40}", args.foundry_account):
        parser.error("expected a Foundry account name")
    # The isolated, legacy SSH probe intentionally ships only the standard library.
    from .providers import ahp

    return ahp.run(
        host, ip, args.identity, args.connection_token_file, args.profile_dir, args.foundry_account
    )
