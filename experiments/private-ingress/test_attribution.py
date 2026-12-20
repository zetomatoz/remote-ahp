"""Offline cases for Foundry usage reconciliation. No login or network needed."""

from datetime import datetime
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4
from attribution_report import compare, timespan, selected_rows


class AttributionTests(TestCase):
    def setUp(self):
        self.me = str(uuid4())
        self.req = str(uuid4())
        self.local = {
            "ids": {"apim-request-id": self.req},
            "status": 200,
            "completed": True,
            "input": 19,
            "output": 3,
            "auth": "user",
            "time": "date",
        }
        self.record = {
            "correlation": self.req.upper(),
            "status": "200",
            "caller": self.me,
            "deployment": "gpt-5-nano",
            "prompt": "19",
            "completion": "3",
        }

    @patch("builtins.print")
    def test_count_distinct_matching_requests(self, _):
        self.assertEqual(
            compare([self.local] * 2, [self.record] * 2, self.me), {"requests": 1, "input": 19, "output": 3}
        )

    @patch("builtins.print")
    def test_no_guess_on_incomplete_or_conflicting_data(self, _):
        for change in (
            dict(caller=None),
            dict(status="401"),
            dict(status=None),
            dict(caller=str(uuid4())),
            dict(correlation=str(uuid4())),
            dict(prompt="18"),
            dict(deployment="other"),
        ):
            self.assertFalse(compare([self.local], [dict(self.record, **change)], self.me))
        self.assertFalse(compare([self.local], [self.record, dict(self.record, prompt="8")], self.me))

    @patch("builtins.print")
    def test_exclude_denials_and_managed_identity(self, _):
        for update in (dict(status=401), dict(completed=False), dict(auth="anonymous"), dict(auth="managed")):
            self.assertFalse(compare([dict(self.local, **update)], [self.record], self.me))

    @patch("builtins.print")
    def test_distinguish_zero_from_absent_usage(self, _):
        local = dict(self.local, output=0)
        self.assertEqual(
            compare([local], [dict(self.record, completion=0)], self.me),
            {"requests": 1, "input": 19, "output": 0},
        )
        self.assertFalse(compare([local], [dict(self.record, completion=None)], self.me))

    def test_timespan_uses_response_timestamps_even_after_ingestion_delay(self):
        rows = [{"time": "2026-01-10T01:05:30+01:00"}, {"time": "2026-01-10T00:01:00+00:00"}]
        self.assertEqual(timespan(rows), "2026-01-09T23:59:00Z/2026-01-10T00:07:30Z")
        with self.assertRaises(ValueError):
            timespan([])

    def test_separate_windows_keep_the_original_records(self):
        rows = [{"time": "2026-01-10T00:01:00+00:00"}, {"time": "2026-01-10T00:05:00+00:00"}]
        self.assertEqual(selected_rows(rows, datetime.fromisoformat(rows[-1]["time"])), [rows[-1]])
        self.assertEqual(len(selected_rows(rows, None)), 2)
        with self.assertRaises(ValueError):
            selected_rows(rows, datetime(2026, 1, 10))
