"""Offline checks for the remote Copilot to Toolbox path."""

import json
from unittest import TestCase
from unittest.mock import Mock, patch

from desktop_toolbox import LEARN, config, route, services_ip, set_toolbox


class ToolboxTests(TestCase):
    def test_private_config_and_scoped_grant(self):
        policy, url = route("acatest", "test-mid", "3", authenticated=True)
        self.assertEqual(policy["defaultAction"], "Deny")
        model, toolbox = policy["rules"]
        self.assertEqual(model["match"]["path"], "/openai/v1/responses")
        match = toolbox["match"]
        self.assertEqual(match["methods"], ["POST"])
        self.assertEqual(match["host"], "acatest.services.ai.azure.com")
        self.assertEqual(match["path"], "/api/projects/agent-test/toolboxes/aca-check/versions/3/mcp")
        self.assertEqual(url, "https://" + match["host"] + match["path"] + "?api-version=v1")
        self.assertEqual(
            config(url), {"mcpServers": {"foundry": {"type": "http", "url": url, "tools": [LEARN]}}}
        )
        rm, auth = toolbox["action"]["headers"]
        self.assertEqual(rm, dict(name="api-key", operation="Remove"))
        identity = auth["valueRef"]["managedIdentityRef"]
        self.assertEqual(identity["identityResourceId"], "test-mid")
        self.assertEqual(identity["resource"], "https://ai.azure.com")
        self.assertNotEqual(
            model["action"]["headers"][1]["valueRef"]["managedIdentityRef"]["resource"], identity["resource"]
        )
        anonymous, _ = route("acatest", "test-mid", "3", authenticated=False)
        self.assertEqual(anonymous["rules"][1]["action"], {"type": "Allow"})

    def test_select_dns_member_instead_of_first_ip(self):
        nic = {
            "ipConfigurations": [
                {
                    "privateIPAddress": "10.0.0.4",
                    "privateLinkConnectionProperties": {"fqdns": ["acatest.openai.azure.com"]},
                },
                {
                    "privateIPAddress": "10.0.0.6",
                    "privateLinkConnectionProperties": {"fqdns": ["acatest.services.ai.azure.com"]},
                },
            ]
        }
        self.assertEqual(services_ip(nic, "acatest"), "10.0.0.6")
        with self.assertRaises(RuntimeError):
            services_ip(nic, "unrelated")
        nic["ipConfigurations"].append(nic["ipConfigurations"][-1])
        with self.assertRaises(RuntimeError):
            services_ip(nic, "acatest")

    def test_no_unpinned_versions(self):
        for v in ("0", "-1", "1*", "../1", "latest", "1/mcp", "?api-version=v1"):
            with self.assertRaises(RuntimeError):
                route("acatest", "test-mid", v, authenticated=True)

    def task(self):
        task = Mock(vnet="acatest", rec={"phase": "ready"})
        tag = {"acaTaskTrial": "acatest"}
        task.azure.side_effect = [
            {"id": "mid", "tags": tag},
            {
                "id": "account",
                "tags": tag,
                "properties": {"disableLocalAuth": True, "publicNetworkAccess": "Disabled"},
            },
            {
                "privateLinkServiceConnections": [
                    {
                        "privateLinkServiceId": "account",
                        "privateLinkServiceConnectionState": {"status": "Approved"},
                    }
                ],
                "networkInterfaces": [{"id": "nic"}],
            },
            {
                "ipConfigurations": [
                    {
                        "privateIPAddress": "10.0.0.9",
                        "privateLinkConnectionProperties": {"fqdns": ["acatest.services.ai.azure.com"]},
                    }
                ]
            },
        ]
        return task

    def test_failure_resets_model_only(self):
        for outcomes in (["200"], ["401", "[]"], ["401", json.dumps([LEARN, "unexpected"])]):
            with (
                patch("desktop_toolbox.apply") as apply,
                patch("desktop_toolbox.child", side_effect=outcomes),
                patch("desktop_toolbox.switch") as switch,
            ):
                with self.assertRaises(RuntimeError):
                    set_toolbox(self.task(), "1", enable=True)
                switch.assert_not_called()
                self.assertEqual(len(apply.call_args.args[2]["rules"]), 1)

    def test_switch_after_verified_list(self):
        with (
            patch("desktop_toolbox.apply"),
            patch("desktop_toolbox.child", side_effect=["401", json.dumps([LEARN])]),
            patch("desktop_toolbox.switch") as switch,
        ):
            set_toolbox(self.task(), "1", enable=True)
            switch.assert_called_once()
            self.assertTrue(switch.call_args.kwargs["enable"])
