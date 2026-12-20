"""Verify transport selection without Azure access or real sign-in."""
from unittest.mock import patch

import pytest

from aca_tunnel import cli

HOST = "sandbox--8080.env.eastus2.azurecontainerapps.io"
IP = "10.203.1.4"
PRIVATE = ["--host", HOST, "--ip", IP]


@pytest.mark.parametrize("options", [[], ["--transport", "wstunnel"]])
def test_private_default(options):
    with patch.object(cli.wstunnel, "run", return_value=0) as connect:
        assert cli.main(options + PRIVATE) == 0
    connect.assert_called_once_with(HOST, IP, None)


@pytest.mark.parametrize("argv", [
    [], ["--host", HOST], ["--ip", IP], ["--session", "fix"], ["--sessions-file", "map"],
    PRIVATE + ["--transport", "aca-exec"], PRIVATE + ["--transport", "wstunnel"] * 2,
    PRIVATE + ["--token", "secret-value"], PRIVATE + ["--sandbox-id", "old-target"],
])
def test_refuse_bad_or_mixed_settings(argv, capsys):
    with patch.object(cli.wstunnel, "run") as ws, pytest.raises(SystemExit) as exc:
        cli.main(argv)
    assert exc.value.code
    ws.assert_not_called()
    output = capsys.readouterr()
    assert not output.out and "secret-value" not in output.err


def test_private_failure_stops_before_auth():
    with patch("socket.getaddrinfo", return_value=[]), patch.object(cli.wstunnel, "ingress_token") as auth:
        with pytest.raises(SystemExit, match="private endpoint"):
            cli.main(PRIVATE)
        auth.assert_not_called()
