"""OpenSSH ProxyCommand for private ACA Sandbox ingress via wstunnel."""

import argparse

from .providers import wstunnel
from .sessions import resolve


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="aca-tunnel", description=__doc__, allow_abbrev=False,
        usage="%(prog)s [--identity UUID] (--session NAME --sessions-file PATH | --host HOST --ip IP)",
    )
    # Existing aliases may explicitly name the sole supported transport.
    parser.add_argument("--transport", choices=("wstunnel",), action="append", help=argparse.SUPPRESS)
    parser.add_argument("--session", action="append", help="logical session name")
    parser.add_argument("--sessions-file", action="append", help="path to the private JSON session map")
    wstunnel.add_arguments(parser, required=False)
    args, unknown = parser.parse_known_args(argv)
    if unknown:
        parser.error("unexpected arguments")
    if args.transport and len(args.transport) != 1:
        parser.error("duplicate transport option")
    if args.session or args.sessions_file:
        if args.host is not None or args.ip is not None:
            parser.error("cannot override a named session")
        if len(args.session or []) != 1 or len(args.sessions_file or []) != 1:
            parser.error("supply exactly one --session and one --sessions-file")
        host, ip = resolve(args.sessions_file[0], args.session[0])
    else:
        if not args.host or not args.ip:
            parser.error("supply a named session or both --host and --ip")
        host, ip = args.host, args.ip
    return wstunnel.run(host, ip, args.identity)
