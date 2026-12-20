import json
from unittest.mock import patch

import pytest

from aca_tunnel import cli
from aca_tunnel.providers import ahp


def target(number):
    return {
        "sandbox_id": f"aaaaaaaa-1234-4321-8888-{number:012d}",
        "host": f"s{number}--8080.env.eastus2.azurecontainerapps.io",
        "ip": "10.203.1.4",
    }


def invoke(tmp_path, entries, session="fix", *extra):
    path = tmp_path / "sessions.json"
    path.write_text(entries if isinstance(entries, str) else json.dumps(entries))
    return cli.main(
        ["--sessions-file", str(path), "--session", session, "--connection-token-file", "key", *extra]
    )


def test_one_sandbox_per_session_shared_network_and_reconnect(tmp_path):
    sessions = {"fix": target(1), "test": target(2)}
    with patch.object(ahp, "run", return_value=0) as run:
        for name, n in (("fix", 1), ("test", 2), ("fix", 1)):
            assert invoke(tmp_path, sessions, name) == 0
            assert run.call_args.args[:3] == (target(n)["host"], target(n)["ip"], None)


@pytest.mark.parametrize(
    "entries",
    [
        {"fix": target(1), "test": {**target(2), "sandbox_id": target(1)["sandbox_id"].upper()}},
        {"fix": target(1), "test": {**target(2), "host": target(1)["host"].upper() + "."}},
        {"fix": target(1), "test": {"share_with": "fix"}},
        {"fix": {"share_with": "missing"}},
        {"fix": {"share_with": "test"}, "test": {"share_with": "fix"}},
        {"fix": {**target(1), "allow_sharing": "false"}},
        {"fix": {**target(1), "share_with": "test"}},
        {"test": target(2)},
        '{"fix": {}, "fix": {}}',
    ],
)
def test_ambiguous_or_unknown_session_never_connects(tmp_path, entries):
    with patch.object(ahp, "run") as run, pytest.raises(SystemExit):
        invoke(tmp_path, entries)
    run.assert_not_called()


def test_sharing_requires_two_explicit_settings(tmp_path):
    sessions = {"fix": {**target(1), "allow_sharing": True}, "test": {"share_with": "fix"}}
    with patch.object(ahp, "run", return_value=0) as run:
        assert invoke(tmp_path, sessions, "test") == 0
        assert run.call_count == 1 and run.call_args.args[:3] == (target(1)["host"], target(1)["ip"], None)


@pytest.mark.parametrize(
    "extra",
    [
        ["--ip", "10.2.3.4"],
        ["--host", "other"],
        ["--transport", "aca-exec"],
        ["--session", "other"],
        ["--sessions-file", "another.json"],
    ],
)
def test_no_inline_override(tmp_path, extra):
    with patch.object(ahp, "run") as run, pytest.raises(SystemExit):
        invoke(tmp_path, {"fix": target(1)}, "fix", *extra)
    run.assert_not_called()
