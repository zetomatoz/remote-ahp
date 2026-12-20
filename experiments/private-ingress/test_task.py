"""Local checks for lifecycle, private model rules and MCP. No Azure calls."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from model import policy, transform
from session_mcp import handle
from task import Task, locked, save, task_id, validate_assignment
from trial_profile import create


class TaskTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.record = {
            "name": "issue-4",
            "run": "0123456789ab",
            "principal": None,
            "phase": "ready",
            "expires": int(time.time()) + 3600,
            "target": {"sandbox_id": str(uuid4()), "host": "example.invalid", "ip": "10.203.1.6"},
            "alias": "aca-0123456789ab-issue-4",
            "pin": "ssh-ed25519 test",
        }
        self.row = {
            "id": self.record["target"]["sandbox_id"],
            "labels": {"trial": "0123456789ab-issue-4"},
            "state": "Running",
        }
        t = self.task = Task.__new__(Task)
        t.root = self.root
        t.tasks = {"issue-4": self.record}
        t.state = {"tasks": t.tasks}
        t.statefile = self.root / "tasks.json"
        t.original_identity = {"principalId": "probe"}
        t.rg, t.sub, t.region = "test", str(uuid4()), "eastus2"
        t.select("issue-4")
        t.folder.mkdir()
        t.list = Mock(return_value=[self.row])
        t.sandbox = Mock()
        t.ingress = Mock(return_value=self.record["target"]["host"])
        t.remote = Mock(return_value=self.record["pin"])
        t.clients = Mock(return_value=[])
        t.verify_ssh = Mock()

    def test_invalid_names(self):
        for value in ("main", "head", "config", "x/../x", "x;y", "A", "a" * 32, "x\n", "-x", "x y"):
            with self.assertRaises(argparse.ArgumentTypeError):
                task_id(value)
        self.assertEqual(task_id("task-7"), "task-7")

    def test_no_substitution(self):
        for rows in (
            [],
            [self.row, self.row],
            [dict(self.row, id=str(uuid4()))],
            [dict(self.row, labels={"trial": "other"})],
        ):
            with self.assertRaises(RuntimeError):
                validate_assignment(self.record, rows)
        self.task.remote.return_value = "unexpected"
        with self.assertRaises(RuntimeError):
            self.task.check_host()
        self.task.ingress.return_value = "different.invalid"
        with self.assertRaises(RuntimeError):
            self.task.check_host()

    def test_up_reuses_only_original_assignment(self):
        args = argparse.Namespace(task="issue-4", principal=None, foundry=None)
        self.task.allocate(args)
        self.task.verify_ssh.assert_called_once()
        self.task.sandbox.assert_not_called()
        args.principal = str(uuid4())
        with self.assertRaises(RuntimeError):
            self.task.allocate(args)
        self.task.tasks["second"] = {}
        args.task = "third"
        with self.assertRaises(RuntimeError):
            self.task.allocate(args)

    def test_expired_cannot_reconnect(self):
        self.record["expires"] = 0
        with self.assertRaises(RuntimeError):
            self.task.reconnect()
        self.task.verify_ssh.assert_not_called()

    def test_cleanup_refuses_other_id_or_client(self):
        self.task.clients.return_value = [{"tags": {"acawssRun": "not-mine"}}]
        with self.assertRaises(RuntimeError):
            self.task.down()
        self.task.clients.return_value = []
        self.task.list.return_value = [dict(self.row, id=str(uuid4()))]
        with self.assertRaises(RuntimeError):
            self.task.down()
        self.task.sandbox.assert_not_called()

    def test_disconnect_retains_sandbox_and_rotates_client_on_explicit_resume(self):
        t = self.task
        original = t.client
        t.disconnect()
        self.assertEqual(self.record["phase"], "disconnected")
        t.sandbox.assert_not_called()
        self.assertTrue(t.folder.exists())
        with patch.object(t, "connect") as connect:
            t.reconnect()
            connect.assert_called_once()
        self.assertNotEqual(t.client, original)
        self.assertEqual(t.rec["target"]["sandbox_id"], self.row["id"])

    def test_resume_resets_the_recorded_toolbox_before_model_setup(self):
        t = self.task
        t.rec.update(phase="disconnected", desktop_toolbox="1", foundry="acatest")
        t.select(t.name)
        # Stop at the model check. Never start an actual public client in a local test.
        with patch("desktop_toolbox.switch") as switch, patch(
            "model.configure_model", side_effect=RuntimeError("stop before network")
        ), self.assertRaisesRegex(RuntimeError, "stop before network"):
            t.reconnect()
        switch.assert_called_once_with(
            t, self.row["id"],
            "https://acatest.services.ai.azure.com/api/projects/agent-test/toolboxes/aca-check/versions/1/mcp?api-version=v1",
            enable=False,
        )
        self.assertNotIn("desktop_toolbox", t.rec)

    def test_disconnect_refuses_direct_or_incorrect_client(self):
        self.record["principal"] = str(uuid4())
        with self.assertRaises(RuntimeError):
            self.task.disconnect()
        self.record["principal"] = None
        self.task.clients.return_value = [{"tags": {"acawssRun": "different"}}]
        with self.assertRaises(RuntimeError):
            self.task.disconnect()
        self.task.sandbox.assert_not_called()

    def test_stop_and_resume_original(self):
        t = self.task
        t.stop()
        t.sandbox.assert_called_once_with("stop", "--id", self.row["id"])
        self.assertEqual(self.record["phase"], "stopped")
        stopped = [dict(self.row, state="Stopped")]
        t.list.side_effect = [stopped, stopped, [self.row]]
        with patch.object(t, "connect") as connect:
            t.reconnect()
        connect.assert_called_once()
        t.sandbox.assert_called_with("resume", "--id", self.row["id"])

    def test_last_task_only_releases_endpoint(self):
        t = self.task
        t.tasks["second"] = {}
        t.list.side_effect = [[self.row], []]
        with patch("task.command") as cmd:
            t.down()
        cmd.assert_not_called()
        self.assertFalse(t.folder.exists())
        self.assertEqual(list(json.loads(t.statefile.read_text())["tasks"]), ["second"])

    def test_recovery_rotates_client_preserves_sandbox(self):
        t = self.task
        self.record["phase"] = "connecting"
        first = (t.client, self.record["alias"], self.row["id"])
        with patch.object(t, "connect") as connect:
            t.reconnect()
        connect.assert_called_once()
        self.assertNotEqual(t.client, first[0])
        self.assertEqual((t.rec["alias"], t.rec["target"]["sandbox_id"]), first[1:])
        saved = json.loads((t.folder / "target.json").read_text())
        self.assertEqual("acawss-pair-" + saved["run"], t.client)
        t.clients.return_value = [{"tags": {"acawssRun": t.run}}]
        with self.assertRaises(RuntimeError):
            t.remove_client()

    def test_principal_does_not_bleed_between_tasks(self):
        t = self.task
        oid = str(uuid4())
        t.tasks["second"] = dict(self.record, name="second", principal=oid, run="ba9876543210")
        t.select("second")
        self.assertEqual(t.identity["principalId"], oid)
        t.select("issue-4")
        self.assertEqual(t.identity["principalId"], "probe")

    def test_private_state_and_strict_ssh(self):
        with locked(self.root):
            save(self.root / "record", self.record)
            self.task.configure()
        self.assertFalse((self.root / "record").stat().st_mode & 0o077)
        config = (self.task.folder / "config").read_text()
        self.assertIn("StrictHostKeyChecking yes", config)
        self.assertIn("IdentityAgent none", config)
        self.assertIn("mac_proxy.py", config)
        self.assertNotIn("aca-exec", config)
        self.root.chmod(0o755)
        with self.assertRaises(RuntimeError), locked(self.root):
            pass


class ModelTests(unittest.TestCase):
    def test_deny_by_default_and_identity_scope(self):
        p = policy("acatest", "test-identity", True)
        self.assertEqual(p["defaultAction"], "Deny")
        (rule,) = p["rules"]
        self.assertEqual(
            rule["match"],
            dict(host="acatest.services.ai.azure.com", methods=["POST"], path="/openai/v1/responses"),
        )
        remove, auth = rule["action"]["headers"]
        self.assertEqual(remove, dict(name="api-key", operation="Remove"))
        self.assertEqual(auth["valueRef"]["managedIdentityRef"]["identityResourceId"], "test-identity")
        self.assertNotIn("valueRef", json.dumps(policy("acatest", "test-identity", False)))
        with self.assertRaises(RuntimeError):
            policy("*.example", "test-identity", True)
        tb = transform("example", "/path", "test-identity", "https://ai.azure.com")
        self.assertIn("https://ai.azure.com", json.dumps(tb))

    def test_tools_only(self):
        def rpc(method, **params):
            return handle(dict(jsonrpc="2.0", id=1, method=method, params=params))

        self.assertEqual(list(rpc("initialize")["result"]["capabilities"]), ["tools"])
        (tool,) = rpc("tools/list")["result"]["tools"]
        self.assertEqual(tool["name"], "session_stamp")
        self.assertIn("ACA-", rpc("tools/call", name="session_stamp")["result"]["content"][0]["text"])
        self.assertIn("error", rpc("tools/call", name="session_stamp", arguments={"command": "whoami"}))
        self.assertIn("error", rpc("tools/call", name="exec"))
        self.assertIn("error", rpc("resources/list"))

    def test_isolated_profile(self):
        with TemporaryDirectory() as name:
            path = Path(name) / "profile"
            create(path, "acatest")
            (provider,) = json.loads((path / "User/chatLanguageModels.json").read_text())
            self.assertNotIn("apiKey", provider)
            model = provider["models"][0]
            self.assertTrue(model["thinking"] and model["streaming"])
            rule, = policy("acatest", "test-identity", True)["rules"]
            self.assertEqual(model["url"], "https://" + rule["match"]["host"] + rule["match"]["path"])
            self.assertNotIn("requestHeaders", model)
            self.assertEqual(len(provider["models"]), 1)
            with self.assertRaises(FileExistsError):
                create(path, "acatest")
