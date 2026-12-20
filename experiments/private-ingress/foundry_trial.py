"""Set up or remove one private, disposable Foundry trial on the default acawss VNet."""

import argparse
import json
import os
import re
import subprocess
import time
from uuid import UUID

from pair_trial import HERE, command
from probe import check

ZONES = [
    "privatelink." + name
    for name in ("openai.azure.com", "services.ai.azure.com", "cognitiveservices.azure.com")
]
API = "2025-06-01"


class TrialAccount:
    def __init__(self):
        self.name = os.environ["FOUNDRY"]
        self.rg = os.environ["RG"]
        self.sub = str(UUID(os.environ["SUBSCRIPTION"]))
        check(
            re.fullmatch("acatask[a-f0-9]{10,12}", self.name), "Use acatask and 10 to 12 random lowercase hex digits"
        )
        check(
            command("az", "account", "show", "--query", "id", "-o", "tsv") == self.sub, "Wrong subscription"
        )
        outputs = self.az("deployment", "group", "show", "-g", self.rg, "-n", "acawss-network")["properties"][
            "outputs"
        ]
        self.group = outputs["sandboxGroup"]["value"]
        check(re.fullmatch("acawss-sg-[a-z0-9]{13}", self.group), "Unexpected group")
        self.region = "eastus2"
        root = f"/subscriptions/{self.sub}/resourceGroups/{self.rg}/providers/"
        self.vnet = root + "Microsoft.Network/virtualNetworks/acawss-vnet"
        check(
            outputs["probeSubnetId"]["value"].lower() == (self.vnet + "/subnets/probe").lower(),
            "Only the default test VNet is supported",
        )
        group = self.az(
            "resource",
            "show",
            "-g",
            self.rg,
            "-n",
            self.group,
            "--resource-type",
            "Microsoft.App/sandboxGroups",
            "--api-version",
            "2026-07-01",
        )
        check(
            group["location"] == self.region and group["properties"]["publicNetworkAccess"] == "Disabled",
            "Expected a private East US 2 trial foundation",
        )
        self.aca = [
            "aca",
            "-s",
            self.sub,
            "-g",
            self.rg,
            "--region",
            self.region,
            "--sandbox-group",
            self.group,
        ]
        check(json.loads(command(*self.aca, "sandbox", "list", "-o", "json")) == [], "Need an idle group")
        self.subnet = self.vnet + "/subnets/" + self.name
        self.account = root + "Microsoft.CognitiveServices/accounts/" + self.name
        self.mid = root + "Microsoft.ManagedIdentity/userAssignedIdentities/" + self.name
        self.project = self.account + "/projects/agent-test"

    def az(self, *args, write=False):
        output = command(
            "az",
            *args,
            "--only-show-errors",
            "--subscription",
            self.sub,
            "-o",
            "none" if write else "json",
            timeout=900,
        )
        return None if write else json.loads(output or "null")

    def group_action(self, *args):
        command(*self.aca, "sandboxgroup", *args, "-o", "json", timeout=360)

    def roles(self, principal, add, tools):
        for role, scope in (("Cognitive Services OpenAI User", self.account), ("Foundry User", self.project)):
            if role == "Foundry User" and not tools:
                continue
            if add:
                self.az(
                    "role",
                    "assignment",
                    "create",
                    "--role",
                    role,
                    "--assignee-object-id",
                    principal,
                    "--assignee-principal-type",
                    "ServicePrincipal",
                    "--scope",
                    scope,
                    write=True,
                )
            else:
                for item in self.az("role", "assignment", "list", "--scope", scope):
                    if (
                        item["principalId"] == principal
                        and item["scope"].lower() == scope.lower()
                        and item["roleDefinitionName"] == role
                    ):
                        self.az("role", "assignment", "delete", "--ids", item["id"], write=True)

    def up(self, tools):
        for resource in self.az("resource", "list", "-g", self.rg):
            check(resource["name"].lower() not in [self.name, *ZONES], "Name or private DNS zone in use")
        subnets = self.az("network", "vnet", "subnet", "list", "-g", self.rg, "--vnet-name", "acawss-vnet")
        check(all(item["name"] != self.name for item in subnets), "Subnet already exists")
        print("Deploying private Foundry. Check the deployment if interrupted.", flush=True)
        self.az(
            "deployment",
            "group",
            "create",
            "-g",
            self.rg,
            "-n",
            self.name,
            "--template-file",
            str(HERE / "foundry.bicep"),
            "--parameters",
            "accountName=" + self.name,
            write=True,
        )
        self.group_action("network", "create", "--name", self.name, "--vnet-subnet-id", self.subnet)
        self.az(
            "identity",
            "create",
            "-g",
            self.rg,
            "-n",
            self.name,
            "-l",
            self.region,
            "--tags",
            "acaTaskTrial=" + self.name,
            write=True,
        )
        identity = self.az("identity", "show", "-g", self.rg, "-n", self.name)
        self.group_action("identity", "assign", "--user-assigned", self.mid)
        self.roles(identity["principalId"], True, tools)
        print("Ready. Allow time for RBAC propagation.")

    def down(self):
        args = ["-g", self.rg, "-n", self.name]
        outputs = self.az("deployment", "group", "show", *args)["properties"]["outputs"]
        for key, expected in (
            ("accountId", self.account),
            ("projectId", self.project),
            ("subnetId", self.subnet),
        ):
            check(outputs[key]["value"].lower() == expected.lower(), "Wrong deployment")
        identity = self.az("identity", "show", *args)
        for item in (
            identity,
            self.az("cognitiveservices", "account", "show", *args),
            self.az("network", "private-endpoint", "show", *args),
        ):
            check(item["tags"]["acaTaskTrial"] == self.name, "Unexpected resource owner")
        for name in ZONES:
            zone = self.az("network", "private-dns", "zone", "show", "-g", self.rg, "-n", name)
            links = self.az("network", "private-dns", "link", "vnet", "list", "-g", self.rg, "-z", name)
            records = self.az("network", "private-dns", "record-set", "list", "-g", self.rg, "-z", name)
            check(
                zone["tags"]["acaTaskTrial"] == self.name
                and len(links) == 1
                and links[0]["name"] == self.name
                and links[0]["virtualNetwork"]["id"].lower() == self.vnet.lower()
                and sorted(r["name"] for r in records) == sorted(["@", self.name]),
                "Unexpected DNS use",
            )
        deployments = self.az("cognitiveservices", "account", "deployment", "list", *args)
        projects = self.az(
            "rest", "--url", f"https://management.azure.com{self.account}/projects?api-version={API}"
        )
        check(
            [d["name"] for d in deployments] == ["gpt-5-nano"]
            and [p["id"].lower() for p in projects["value"]] == [self.project.lower()],
            "Account has changed",
        )
        print("Removing scoped roles and sandbox dependencies", flush=True)
        self.roles(identity["principalId"], False, True)
        self.group_action("identity", "remove", "--user-assigned", self.mid)
        self.group_action("network", "delete", "--name", self.name)
        self.az("identity", "delete", *args, write=True)
        print("Removing private endpoint and owned zones", flush=True)
        self.az("network", "private-endpoint", "delete", *args, write=True)
        for zone in ZONES:
            self.az("network", "private-dns", "link", "vnet", "delete", *args, "-z", zone, "-y", write=True)
            records = self.az("network", "private-dns", "record-set", "list", "-g", self.rg, "-z", zone)
            check([r["name"] for r in records] == ["@"], "DNS still in use")
            self.az("network", "private-dns", "zone", "delete", "-g", self.rg, "-n", zone, "-y", write=True)
        print("Removing model and test account without purging", flush=True)
        self.az(
            "cognitiveservices",
            "account",
            "deployment",
            "delete",
            *args,
            "--deployment-name",
            "gpt-5-nano",
            write=True,
        )
        self.az("resource", "delete", "--ids", self.project, "--api-version", API, write=True)
        self.az("cognitiveservices", "account", "delete", *args, write=True)
        for attempt in range(8):
            try:
                self.az("network", "vnet", "subnet", "delete", "--ids", self.subnet, write=True)
                break
            except (RuntimeError, subprocess.TimeoutExpired):
                if attempt == 7:
                    raise
                time.sleep(15)
        print("Trial account teardown requested. Verify inventory and billing.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=["up", "down"])
    parser.add_argument(
        "--tools", action="store_true", help="Also grant Foundry User on the disposable project"
    )
    options = parser.parse_args()
    trial = TrialAccount()
    if options.operation == "up":
        trial.up(options.tools)
    else:
        trial.down()
