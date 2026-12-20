"""Resolve explicit, operator-provided private destinations for logical sessions."""

from __future__ import annotations

import json
from pathlib import Path
import re
from uuid import UUID


def _unique(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError("duplicate JSON key")
        result[name] = value
    return result


def _validate(sessions):
    if not isinstance(sessions, dict) or not sessions:
        raise ValueError("expected a nonempty session map")
    owners, hosts = set(), set()
    required = {"sandbox_id", "host", "ip"}
    for name, entry in sessions.items():
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", name) or not isinstance(entry, dict):
            raise ValueError("invalid session name or entry")
        if "share_with" in entry:
            if set(entry) != {"share_with"} or not isinstance(entry["share_with"], str):
                raise ValueError("shared sessions may only reference a primary session")
            continue
        if not required <= set(entry) or set(entry) - required - {"allow_sharing"}:
            raise ValueError("expected sandbox_id, host, ip and optional allow_sharing")
        if not all(isinstance(entry[key], str) and entry[key] for key in required):
            raise ValueError("invalid sandbox destination")
        if not isinstance(entry.get("allow_sharing", False), bool):
            raise ValueError("allow_sharing must be a boolean")
        sandbox = UUID(entry["sandbox_id"])
        host = entry["host"].lower().rstrip(".")
        if sandbox in owners or host in hosts:
            raise ValueError("each primary session needs a distinct sandbox ID and ingress hostname")
        owners.add(sandbox)
        hosts.add(host)
    for entry in sessions.values():
        if "share_with" in entry:
            owner = sessions.get(entry["share_with"], {})
            if owner.get("allow_sharing") is not True:
                raise ValueError("sharing requires a primary session with allow_sharing enabled")


def resolve(file, name):
    """Reject ambiguous assignments before DNS lookup, authentication or I/O with Azure."""
    try:
        sessions = json.loads(Path(file).read_text(encoding="utf-8"), object_pairs_hook=_unique)
        _validate(sessions)
        entry = sessions[name]
        if "share_with" in entry:
            entry = sessions[entry["share_with"]]
        return entry["host"], entry["ip"]
    except (OSError, KeyError, UnicodeError, json.JSONDecodeError):
        raise SystemExit("aca-tunnel: unreadable session map or unknown session") from None
    except ValueError as exc:
        raise SystemExit(f"aca-tunnel: invalid session map ({exc})") from None
