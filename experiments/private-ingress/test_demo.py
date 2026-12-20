"""Exercise the operator-only demo path without Azure, VS Code or user SSH state."""

import argparse
import json
import unittest
from unittest.mock import patch
from uuid import uuid4

import test_task


class DemoTests(unittest.TestCase):
    setUp = test_task.TaskTests.setUp

    def test_replay_keeps_three_stopped_experiments_and_requires_idle_group(self):
        t = self.task
        t.tasks.clear()
        rows = []
        for i, name in enumerate(("mcp", "delegated", "tooluser")):
            run = f"{i:012x}"
            sid = str(uuid4())
            t.tasks[name] = dict(
                self.record,
                name=name,
                run=run,
                target=dict(self.record["target"], sandbox_id=sid),
                foundry="demoaccount",
                phase="disconnected",
                expires=0,
            )
            rows.append(dict(id=sid, labels={"trial": run + "-" + name}, state="Stopped"))

        t.list.side_effect = lambda name=None: (
            [row for row in rows if row["labels"]["trial"] == t.run + "-" + name] if name else rows
        )
        args = argparse.Namespace(
            task="tooluser-demo",
            stage_only=True,
            retain_stopped=True,
            temporary_aci=True,
            principal=None,
            foundry="demoaccount",
            minutes=90,
        )
        with (
            patch("task.prepare") as prepare,
            patch("task.command"),
            patch.object(t, "endpoint"),
            patch.object(t, "connect") as connect,
            patch.object(
                t,
                "provision",
                return_value=(
                    dict(self.record["target"], sandbox_id=str(uuid4()), host="demo.invalid"),
                    "pin",
                    "base",
                ),
            ),
        ):
            for change in (
                {"stage_only": False},
                {"retain_stopped": False},
                {"temporary_aci": False},
                {"foundry": "different"},
                {"task": "other"},
            ):
                with self.assertRaises(RuntimeError):
                    t.allocate(argparse.Namespace(**{**vars(args), **change}))
            rows.append(dict(state="Running", labels={"trial": "unrelated"}))
            with self.assertRaises(RuntimeError):
                t.allocate(args)
            rows.pop()
            rows[0]["state"] = "Running"
            with self.assertRaises(RuntimeError):
                t.allocate(args)
            rows[0]["state"] = "Stopped"
            prepare.assert_not_called()
            original = json.dumps(t.tasks, sort_keys=True)
            t.allocate(args)
            self.assertEqual(t.tasks[args.task]["phase"], "staged")
            self.assertEqual(
                json.dumps({n: r for n, r in t.tasks.items() if n != args.task}, sort_keys=True), original
            )
            with self.assertRaises(RuntimeError):
                t.allocate(args)
            connect.assert_not_called()

    def test_demo_validates_generated_config_without_making_an_ssh_connection(self):
        import subprocess
        from demo_window import verify_config

        t = self.task
        name = "tooluser-demo"
        t.tasks[name] = dict(self.record, name=name, alias="aca-0123456789ab-tooluser-demo")
        t.select(name)
        t.configure()
        cfg = subprocess.check_output(
            ["ssh", "-G", "-F", str(t.folder / "config"), t.rec["alias"]],
            text=True,
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        verify_config(cfg, t.folder)
        for wrong in (
            "forwardagent no",
            "stricthostkeychecking true",
            "user acadev",
            "mac_proxy.py",
            "known_hosts",
        ):
            with self.assertRaises(ValueError):
                verify_config(cfg.replace(wrong, "wrong"), t.folder)
