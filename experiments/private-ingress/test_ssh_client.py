"""Bounded synthetic I/O tests. No cloud services or credentials."""
import sys
from unittest import TestCase

from ssh_client import binary_round_trip


class EchoFlowTests(TestCase):
    def test_large_binary_and_partial_tail(self):
        binary_round_trip(["/bin/cat"], size=1024 * 1024 + 37, timeout=8)

    def test_timeout_ends_child(self):
        with self.assertRaises(TimeoutError):
            binary_round_trip([sys.executable, "-c", "import time; time.sleep(10)"], size=32, timeout=0.2)

    def test_corruption_fails(self):
        with self.assertRaisesRegex(RuntimeError, "corruption"):
            binary_round_trip([sys.executable, "-c",
                               "import os; b=os.read(0,32); os.write(1, bytes(n ^ 1 for n in b))"],
                              size=32, timeout=4)
