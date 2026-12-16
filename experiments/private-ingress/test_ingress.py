from copy import deepcopy
from unittest import TestCase

from ingress import policy, verify


class PortPolicyTests(TestCase):
    def setUp(self):
        self.port = policy("tenant", "principal")
        self.domain = "test.westus2.azurecontainerapps.io"
        self.host = "sandbox--8080." + self.domain
        self.port["url"] = "https://" + self.host

    def validate(self, ports):
        return verify(ports, "tenant", "principal", self.domain)

    def test_restrict_to_one_principal(self):
        self.assertEqual(self.validate([self.port]), self.host)
        for field, bad in (("enabled", False), ("tenantIds", []), ("objectIds", []),
                           ("objectIds", ["extra", "principal"]), ("emails", ["extra@example.org"]),
                           ("emailSuffixes", ["example.org"])):
            port = deepcopy(self.port)
            port["auth"]["entraId"][field] = bad
            with self.subTest(field=field, value=bad), self.assertRaises(RuntimeError):
                self.validate([port])

    def test_reject_ambiguous_or_weaker_exposure(self):
        for inventory in ([], [self.port] * 2, [dict(self.port, port=80)],
                          [dict(self.port, url="https://foo.westus2.adcproxy.io")]):
            with self.assertRaises(RuntimeError):
                self.validate(inventory)
        for weak in ({"anonymous": True}, {"github": {"enabled": True}}):
            port = deepcopy(self.port)
            port["auth"].update(weak)
            with self.assertRaises(RuntimeError):
                self.validate([port])
