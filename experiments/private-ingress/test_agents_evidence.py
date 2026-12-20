"""Offline checks for the two-request delegated Agents experiment."""

from unittest import TestCase
from uuid import uuid4

from agents_evidence import compare, scoped_posts


class EvidenceTests(TestCase):
    def setUp(self):
        self.host = "sample.services.ai.azure.com"
        self.calls = []
        self.posts = []
        self.logs = []
        for n in (1, 2):
            t = f"2026-01-01T12:00:0{n}+00:00"
            self.posts.append(t)
            self.calls.append(
                dict(model=True, endpoint=True, seq=n, input=10 * n, output=2, cache=n, start=t, end=t)
            )
            common = dict(cid=str(uuid4()), stream="Streaming", dep="gpt-5-nano", ts=t, i=str(n * 10), o="2")
            self.logs.extend(
                [
                    dict(common, cat="RequestResponse", op="create-response", caller="user", status="200"),
                    dict(common, cat="AzureOpenAIRequestUsage", cached=str(n)),
                ]
            )

    def test_join_distinct_calls_and_cache_is_a_subset(self):
        self.assertEqual(
            compare(self.calls, self.posts, self.logs + self.logs), dict(input=30, output=4, cache=3)
        )

    def test_missing_other_or_conflicting_caller_fails(self):
        for update in (
            dict(caller="other"),
            dict(status="401"),
            dict(i="20"),
            dict(cid=str(uuid4())),
            dict(dep="wrong"),
        ):
            with self.subTest(update=update), self.assertRaises(ValueError):
                compare(self.calls, self.posts, [dict(self.logs[0], **update), *self.logs[1:]])
        with self.assertRaises(ValueError):
            compare(self.calls, self.posts, self.logs[:-1])
        with self.assertRaises(ValueError):
            compare(self.calls, self.posts, [*self.logs, dict(self.logs[0], caller="other")])

    def test_require_two_different_aligned_posts(self):
        for events in (self.posts[:1], self.posts[:1] * 2, [self.posts[0], "2026-01-01T12:00:10Z"]):
            with self.assertRaises(ValueError):
                compare(self.calls, events, self.logs)

    def test_setup_excluded_but_unexpected_session_traffic_fails(self):
        preflight = "2026-01-01T12:00:00Z"
        event = dict(host=self.host, scheme="https", path="/openai/v1/responses", method="POST")
        log = {
            "allowed": [
                dict(host="registry.example.com", timestamp=preflight),
                *(dict(event, timestamp=p) for p in self.posts),
            ]
        }
        self.assertEqual(scoped_posts(log, self.host, preflight), self.posts)
        log["allowed"].append(dict(event, timestamp=self.posts[-1], host="other.example.com"))
        with self.assertRaises(ValueError):
            scoped_posts(log, self.host, preflight)
