"""Verify transport selection without Azure access or real sign-in."""
import subprocess
from unittest.mock import patch

import pytest

from aca_tunnel import cli
from aca_tunnel.config import Target

HOST = "sandbox--8080.env.eastus2.azurecontainerapps.io"
IP = "10.203.1.4"
SUB = "11111111-2222-3333-4444-555555555555"
SANDBOX = "31111111-2222-3333-4444-555555555555"
PRIVATE = ["--host", HOST, "--ip", IP]
EXEC = ["--transport", "aca-exec", "--subscription", SUB, "--resource-group", "rg",
        "--sandbox-group", "group", "--region", "eastus2", "--sandbox-id", SANDBOX]


@pytest.mark.parametrize("options", [[], ["--transport", "wstunnel"]])
def test_private_default(options):
    with patch.object(cli.wstunnel, "run", return_value=0) as connect:
        assert cli.main(options + PRIVATE) == 0
    connect.assert_called_once_with(HOST, IP, None)


def test_credential_and_exec_arguments():
    with patch("aca_tunnel.transport.run_command", return_value=9) as run:
        assert cli.main(EXEC) == 9
    target, sandbox, credential, command = run.call_args.args
    assert (target, sandbox, command) == (Target(SUB, "rg", "group", "eastus2"),
                                          SANDBOX, "exec /usr/sbin/sshd -i -e")
    with patch("subprocess.check_output", return_value="dummy.token\n") as az:
        assert credential.get_token("https://dynamicsessions.io/.default").token == "dummy.token"
        assert az.call_args.args[0][3:7] == ["--subscription", SUB, "--resource", "https://dynamicsessions.io"]
        assert az.call_args.kwargs["stdin"] == subprocess.DEVNULL
        with pytest.raises(ValueError):
            credential.get_token("https://auth.adcproxy.io")
        az.assert_called_once()


@pytest.mark.parametrize("argv", [[], EXEC[2:], PRIVATE + EXEC, ["--transport", "aca-exec"] + EXEC,
                                 PRIVATE + ["--token", "secret-value"], EXEC[:-1] + ["invalid"]])
def test_refuse_bad_or_mixed_settings(argv, capsys):
    with patch.object(cli.wstunnel, "run") as ws, patch("aca_tunnel.transport.run_command") as run:
        with pytest.raises(SystemExit) as exc:
            cli.main(argv)
        assert exc.value.code
        ws.assert_not_called()
        run.assert_not_called()
    output = capsys.readouterr()
    assert not output.out and "secret-value" not in output.err


def test_private_failure_does_not_try_exec_or_auth():
    with patch("socket.getaddrinfo", return_value=[]), patch("aca_tunnel.transport.run_command") as run, \
            patch.object(cli.wstunnel, "ingress_token") as auth:
        with pytest.raises(SystemExit, match="private endpoint"):
            cli.main(PRIVATE)
        run.assert_not_called()
        auth.assert_not_called()


def test_no_exec_error_disclosure_or_fallback():
    with patch.object(cli.wstunnel, "run") as ws, \
            patch("aca_tunnel.transport.run_command", side_effect=RuntimeError("private-details")):
        with pytest.raises(SystemExit, match="ACA Exec failed") as exc:
            cli.main(EXEC)
        assert "private-details" not in str(exc.value)
        ws.assert_not_called()
