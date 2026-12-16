"""Fail closed on the private test group's Azure state, port policy and destination."""
import argparse
import json
import re
import subprocess
from urllib.parse import urlsplit
from uuid import UUID

API = "2026-09-01-preview"


def require(test, reason):
    if not test:
        raise RuntimeError(reason)


def policy(tenant, principal):
    return {"port": 8080, "protocol": "Http", "auth": {
        "anonymous": False,
        "entraId": {"enabled": True, "tenantIds": [tenant], "objectIds": [principal]},
    }}


def verify(ports, tenant, principal, domain):
    require(len(ports) == 1 and ports[0]["port"] == 8080, "Expected just port 8080")
    port = ports[0]
    auth = port["auth"]
    entra = auth["entraId"]
    require(auth.get("anonymous") is False and not (auth.get("github") or {}).get("enabled"),
            "Unexpected anonymous or GitHub access")
    require(entra.get("enabled") is True and entra.get("tenantIds") == [tenant]
            and entra.get("objectIds") == [principal] and not entra.get("emails")
            and not entra.get("emailSuffixes"), "Unexpected Entra scope")
    url = urlsplit(port["url"])
    require(url.scheme == "https" and url.hostname and url.hostname.endswith("." + domain)
            and url.netloc == url.hostname, "Unexpected ingress host")
    return url.hostname


def main(args):
    def az(*cmd):
        return json.loads(subprocess.check_output(
            ["az", *cmd, "--subscription", args.subscription, "-o", "json", "--only-show-errors"],
            text=True) or "null")

    account = az("account", "show")
    tenant, sub = account["tenantId"], account["id"]
    principal = str(UUID(args.principal))
    sandbox = str(UUID(args.sandbox))
    group = az("resource", "show", "-g", args.rg, "-n", args.group, "--resource-type",
               "Microsoft.App/sandboxGroups", "--api-version", "2026-07-01")
    info, region = group["properties"], group["location"]
    require(info["publicNetworkAccess"] == "Disabled" and info["provisioningState"] == "Succeeded",
            "Sandbox group is not private and ready")
    require(re.fullmatch("[a-z0-9]+", region) and info["defaultDomain"].endswith(
        f".{region}.azurecontainerapps.io"), "Unexpected group domain")
    env_id = info["environmentId"]
    env = az("resource", "show", "--ids", env_id, "--api-version", "2026-07-01")["properties"]
    require(env["publicNetworkAccess"] == "Disabled" and env["environmentMode"] == "Express",
            "Expected private-only Express environment")
    pe = az("network", "private-endpoint", "show", "-g", args.rg, "-n", args.endpoint)
    require(any(link["privateLinkServiceId"].lower() == env_id.lower()
                and link["privateLinkServiceConnectionState"]["status"] == "Approved"
                for link in pe["privateLinkServiceConnections"]), "No matching approved private endpoint")
    url = (f"https://management.{region}.azuredevcompute.io/subscriptions/{sub}/resourceGroups/"
           f"{args.rg}/sandboxGroups/{args.group}/sandboxes/{sandbox}/ports")
    resource = "https://dynamicsessions.io"

    def read():
        return az("rest", "--resource", resource, "-m", "get", "-u", f"{url}?api-version={API}")["ports"]

    ports = read()
    if args.add:
        require(ports == [], "Refusing to change an existing port configuration")
        az("rest", "--resource", resource, "-m", "post", "-u", f"{url}/add?api-version={API}",
           "--body", json.dumps(policy(tenant, principal)))
        ports = read()
    print(verify(ports, tenant, principal, info["defaultDomain"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("subscription", "rg", "group", "sandbox", "endpoint", "principal"):
        parser.add_argument("--" + key, required=True)
    parser.add_argument("--add", action="store_true", help="Create port only if inventory is empty")
    main(parser.parse_args())
