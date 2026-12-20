"""Offline checks for the dual delegated trial. Use only synthetic metadata."""

import json
from unittest import TestCase
from unittest.mock import patch, MagicMock
from tempfile import TemporaryDirectory
from pathlib import Path

from desktop_toolbox import endpoint
from toolbox_user import routes, posts, grant, DENY
from model import PATH

NAME = "testaccount"
BUNDLE = "trial-" + "b" * 24


class DelegatedRoutes(TestCase):
    def test_no_credentials_or_extra_routes(self):
        path = "/api/projects/agent-test/toolboxes/aca-check/versions/1/mcp"
        cfg = routes(NAME, BUNDLE)
        self.assertEqual(cfg["defaultAction"], "Deny")
        self.assertEqual(cfg["trafficInspection"], "Full")
        self.assertNotIn("managedIdentity", json.dumps(cfg))
        self.assertEqual(len(cfg["rules"]), 2)
        for rule, target, key in zip(cfg["rules"], [PATH, path], ["INFERENCE", "TOOLBOX"]):
            self.assertEqual(
                rule["match"], dict(host=NAME + ".services.ai.azure.com", path=target, methods=["POST"])
            )
            remove, auth = rule["action"]["headers"]
            self.assertEqual(remove, dict(operation="Remove", name="api-key"))
            self.assertEqual(
                auth,
                dict(
                    operation="Set",
                    name="Authorization",
                    valueRef=dict(secretRef=dict(secretId=BUNDLE, secretKey=key, format="Bearer {value}")),
                ),
            )
        self.assertEqual(routes(NAME, BUNDLE, both=False)["rules"], cfg["rules"][1:])
        for r in routes(NAME)["rules"]:
            self.assertEqual(r["action"], dict(type="Allow"))

    def test_filter_setup_and_classify_protocol_posts(self):
        def row(t, path):
            return dict(
                timestamp=f"2026-01-01T00:00:0{t}Z",
                path=path,
                scheme="https",
                method="POST",
                host=NAME + ".services.ai.azure.com",
            )

        tool = endpoint(NAME, "1").split(".com")[1].split("?")[0]
        rows = [row(1, "/setup"), row(2, tool), row(3, PATH), row(4, tool)]
        q = dict(allowed=rows)
        mark = rows[0]["timestamp"]
        self.assertEqual(
            posts(q, mark, NAME),
            dict(model=[rows[2]["timestamp"]], tool=[rows[1]["timestamp"], rows[3]["timestamp"]]),
        )
        for update in (
            dict(host="elsewhere"),
            dict(path=tool + "/extra"),
            dict(method="GET"),
            dict(scheme="http"),
        ):
            with self.assertRaises(ValueError):
                posts(dict(allowed=rows + [dict(rows[1], **update)]), mark, NAME)

    def test_even_failed_install_detaches_and_removes(self):
        with (
            TemporaryDirectory() as d,
            patch("toolbox_user.install", side_effect=RuntimeError),
            patch("toolbox_user.has_bundle", return_value=False),
            patch("toolbox_user.remove_bundle") as remove,
        ):
            s = MagicMock(dir=Path(d))
            s.name = NAME
            s.binding.return_value = DENY
            with self.assertRaises(RuntimeError), grant(s, both=True):
                self.fail()
            s.apply.assert_called_once_with(DENY)
            remove.assert_called_once()
            self.assertFalse((s.dir / "pending-bundle").exists())

    def test_multiple_mcp_messages_count_as_one_search(self):
        from toolbox_report import check_search

        begin = dict(learn=True, kind="tool.execution_start", ts="2026-01-01T00:00:01Z")
        end = dict(learn=True, kind="tool.execution_complete", ts="2026-01-01T00:00:11Z", success=True)
        times = ["2026-01-01T00:00:02Z", "2026-01-01T00:00:03Z"]
        check_search([begin, end], times)
        for events in ([], [begin], [begin, dict(end, success=False)], [begin, end] * 2):
            with self.assertRaises(ValueError):
                check_search(events, times)
        with self.assertRaises(ValueError):
            check_search([begin, end], ["2026-01-01T00:00:00Z"])

    def test_toolbox_scope_requires_caller_success_and_matching_time(self):
        from toolbox_report import check_tool_records
        from uuid import uuid4

        row = dict(user=True, status="200", ticks="639330443535730127", cid=str(uuid4()))
        ts = ["2026-12-16T18:59:13.573012Z"]
        self.assertEqual(check_tool_records(ts, [row, row]), 0)
        for rows in (
            [],
            [dict(row, status="403")],
            [dict(row, user=False)],
            [dict(row, ticks="639330443545730127")],
            [row, dict(row, cid=str(uuid4()))],
        ):
            with self.assertRaises(ValueError):
                check_tool_records(ts, rows)

    def test_discovery_output_is_limited_to_verified_tool(self):
        from contextlib import nullcontext, redirect_stdout
        from io import StringIO
        from desktop_toolbox import LEARN
        from toolbox_user import preflight

        with (
            TemporaryDirectory() as d,
            patch("toolbox_user.grant", return_value=nullcontext()) as lease,
            patch("toolbox_user.discover") as discover,
            redirect_stdout(StringIO()) as out,
        ):
            s = MagicMock(dir=Path(d), sid="demo")
            s.name = NAME
            (s.dir / "ip").write_text("10.0.0.1")
            discover.return_value = json.dumps([LEARN, "unexpected-name"])
            with self.assertRaises(ValueError):
                preflight(s)
            self.assertFalse((s.dir / "discovered").exists())
            self.assertEqual(out.getvalue(), "")
            discover.return_value = json.dumps([LEARN])
            preflight(s)
            lease.assert_called_with(s, both=False)
            discover.assert_called_with(s.task, s.sid, "10.0.0.1")
            self.assertEqual((s.dir / "discovered").read_text(), s.sid)
            self.assertIn("/api/projects/agent-test/toolboxes/aca-check/versions/1/mcp", out.getvalue())
            self.assertIn(LEARN, out.getvalue())
            self.assertNotIn(NAME, out.getvalue())
            self.assertNotIn("10.0.0.1", out.getvalue())
