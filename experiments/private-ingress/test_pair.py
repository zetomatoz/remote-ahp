import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from pair_trial import Trial, sources


class PrivatePairTests(unittest.TestCase):
    def test_ssh_config_and_distinct_keys(self):
        with tempfile.TemporaryDirectory() as td:
            folder = Path(td).resolve()
            for name, text in sources().items():
                file = folder / name
                file.parent.mkdir(exist_ok=True, parents=True)
                file.write_text(text)
            sys.path.insert(0, str(folder))
            try:
                from pair_client import configure
            finally:
                sys.path.pop(0)
            sessions = {n: dict(sandbox_id=str(uuid4()), ip="10.203.1.4",
                                host=f"{n}--8080.example.eastus2.azurecontainerapps.io")
                        for n in ("fix", "tests")}
            pins = {name: "ssh-ed25519 " + char * 68 for name, char in zip(sessions, "AB")}
            with patch("pair_client.private_target"), patch("pair_client.subprocess.run"):
                with self.assertRaises(RuntimeError):
                    configure(folder, sessions, dict.fromkeys(sessions, pins["fix"]), "ab" * 6)
                aliases = configure(folder, sessions, pins, "ab" * 6)
            for name, alias in aliases.items():
                config = subprocess.check_output(
                    ["ssh", "-G", "-T", "-F", str(folder / "config"), alias],
                    text=True, stdin=subprocess.DEVNULL)
                self.assertIn("user acadev\n", config)
                self.assertIn(f"identityfile {folder}/{name}\n", config)
                self.assertIn("identityagent none\n", config)
                self.assertIn("--transport wstunnel ", config)
                self.assertIn("--session " + name + " ", config)
                self.assertIn("stricthostkeychecking true", config.replace("checking yes", "checking true"))
                self.assertNotIn("aca-exec", config)
                self.assertIn(f"{alias} {pins[name]}\n", (folder / "known_hosts").read_text())
            self.assertNotIn("Bearer", (folder / "config").read_text())
            self.assertEqual(os.stat(folder).st_mode & 0o077, 0)

    def test_cleanup_refuses_unrelated_sandbox_or_client(self):
        trial = Trial.__new__(Trial)
        trial.run, trial.client = "ab" * 6, "test-client"
        trial.opening, trial.creating, trial.attempted = False, True, {"fix"}
        with patch.object(trial, "clients", return_value=[{"tags": {"acawssRun": "other"}}]), \
                patch.object(trial, "list", return_value=[{"labels": {"trial": "unrelated"}}]), \
                patch.object(trial, "azure") as azure, patch.object(trial, "sandbox") as sandbox, \
                patch("builtins.print"):
            with self.assertRaises(RuntimeError):
                trial.cleanup()
            azure.assert_not_called()
            sandbox.assert_not_called()
