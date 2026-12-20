"""Offline tests of the user delegation experiment. Never call Azure."""

import json
import tempfile
from pathlib import Path
from unittest import TestCase
from unittest.mock import Mock, patch

from sandbox_user import correlate, has_bundle, install, policy, remove_bundle, run, transform

HOST = "account.services.ai.azure.com"
BUNDLE = "trial-" + "a" * 24


class SandboxUserTests(TestCase):
    def test_narrow_header_replacement(self):
        cfg = transform(HOST, BUNDLE)
        self.assertEqual(cfg["defaultAction"], "Deny")
        self.assertEqual(cfg["trafficInspection"], "Full")
        (rule,) = cfg["rules"]
        self.assertEqual(rule["match"], {"host": HOST, "path": "/openai/v1/responses", "methods": ["POST"]})
        self.assertEqual(rule["action"]["type"], "Transform")
        remove, auth = rule["action"]["headers"]
        self.assertEqual(remove, {"name": "api-key", "operation": "Remove"})
        self.assertEqual(
            auth,
            {
                "name": "Authorization",
                "operation": "Set",
                "valueRef": {
                    "secretRef": {"secretId": BUNDLE, "secretKey": "INFERENCE", "format": "Bearer {value}"}
                },
            },
        )
        self.assertNotIn("managedIdentityRef", json.dumps(cfg))

    def test_cli_metadata_id_and_collision_detection(self):
        s = Mock()
        s.cli.return_value = json.dumps([{"id": BUNDLE}])
        self.assertTrue(has_bundle(s, BUNDLE))
        self.assertFalse(has_bundle(s, "unrelated"))
        s.cli.return_value = json.dumps([{"name": BUNDLE}])
        with self.assertRaises(ValueError):
            has_bundle(s, BUNDLE)

    def test_secret_is_stdin_only_and_single_line(self):
        s = Mock()
        install(s, BUNDLE, "synthetic.value")
        self.assertNotIn("synthetic.value", str(s.cli.call_args.args))
        self.assertIn("--from-stdin", s.cli.call_args.args)
        self.assertEqual(s.cli.call_args.kwargs["data"], b"INFERENCE=synthetic.value\n")
        with self.assertRaises(ValueError):
            install(s, BUNDLE, "test\nOTHER=value")
        s.cli.assert_called_once()

    def test_refuse_unrelated_secret(self):
        s = Mock()
        with self.assertRaises(ValueError):
            remove_bundle(s, "other-app")
        s.cli.assert_not_called()

    @patch("sandbox_user.trace")
    @patch("sandbox_user.remove_bundle")
    @patch("sandbox_user.install")
    @patch("sandbox_user.has_bundle", side_effect=[False, True])
    def test_failed_call_still_detaches_deletes_and_denies(self, exists, write, delete, trace):
        with tempfile.TemporaryDirectory() as folder:
            s = Mock(host=HOST, dir=Path(folder))
            s.binding.return_value = policy(HOST)
            s.apply.side_effect = lambda cfg: setattr(s.binding, "return_value", cfg)
            s.call.side_effect = [None, RuntimeError("failed request")]
            with self.assertRaisesRegex(RuntimeError, "failed request"):
                run(s, "invalid")
            self.assertEqual(s.apply.call_args_list[-2].args[0], policy(HOST))
            self.assertEqual(
                s.apply.call_args.args[0], {"defaultAction": "Deny", "trafficInspection": "Full", "rules": []}
            )
            delete.assert_called_once_with(s, write.call_args.args[1])
            self.assertFalse((s.dir / "pending-bundle").exists())
            trace.assert_called_once()

    def test_no_reuse_of_one_egress_observation(self):
        rows = [
            dict(time=f"2026-01-01T00:00:0{i}+00:00", auth="user", status=200, completed=True)
            for i in range(3)
        ]
        times = [r["time"] for r in rows]
        self.assertEqual(correlate(rows, times), 3)
        with self.assertRaises(ValueError):
            correlate(rows, times[:2])
        with self.assertRaises(ValueError):
            correlate(rows, times[:2] + ["2026-01-01T00:02:00+00:00"])
