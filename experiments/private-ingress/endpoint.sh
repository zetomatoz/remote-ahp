#!/usr/bin/env bash
# Opt in with SUBSCRIPTION=<uuid> RG=<dedicated-group> bash endpoint.sh on|off
set -euo pipefail
[[ $# == 1 && ( "$1" == on || "$1" == off ) ]] || { echo 'Usage: bash endpoint.sh on|off' >&2; exit 2; }
: "${SUBSCRIPTION:?Set SUBSCRIPTION to the subscription UUID}" "${RG:?Set RG to the existing experiment group}"
[[ -z "${EXISTING_SUBNET_ID:-}${EXISTING_DNS_ZONE_ID:-}" ]] || { echo 'Existing network mode is unsupported.' >&2; exit 2; }
cd "$(dirname "$0")"

# Validate complete IDs from structured CLI results before either mutation.
python3 -I - "$1" <<'PY'
import json, os, re, subprocess, sys

sub, rg = os.environ["SUBSCRIPTION"], os.environ["RG"]
def require(ok, message):
    if not ok:
        raise SystemExit(message)

require(re.fullmatch(r"[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", sub), "Expected subscription UUID")
require(re.fullmatch(r"[a-zA-Z0-9_()][a-zA-Z0-9_().-]{0,89}", rg), "Invalid group name")
root = f"/subscriptions/{sub}/resourceGroups/{rg}/providers"
network = f"{root}/Microsoft.Network"
vnet = f"{network}/virtualNetworks/acawss-vnet"
name = "acawss-pe"
pe = f"{network}/privateEndpoints/{name}"

def azure(*args, write=False):
    cmd = ["az", *args, "--subscription", sub, "--only-show-errors", "-o", "none" if write else "json"]
    result = subprocess.run(cmd, check=True, stdout=subprocess.PIPE)
    if not write:
        return json.loads(result.stdout)

run_id = os.environ.get("ACAWSS_RUN")
require(not run_id or re.fullmatch("[a-f0-9]{12}", run_id), "Bad run ID")

def same(value, expected):
    return isinstance(value, str) and value.lower() == expected.lower()

def resource(path, version):
    item = azure("resource", "show", "--ids", path, "--api-version", version)
    require(same(item["id"], path), "Unexpected Azure resource ID")
    return item

deployment = azure("deployment", "group", "show", "-g", rg, "-n", "acawss-network")
require(same(deployment["id"], f"{root}/Microsoft.Resources/deployments/acawss-network") and
        deployment["properties"]["provisioningState"] == "Succeeded", "Expected a successful acawss-network deployment")
outputs = deployment["properties"]["outputs"]
env = outputs["environmentId"]["value"]
require(outputs["endpointName"]["value"] == name and
        same(outputs["probeSubnetId"]["value"], f"{vnet}/subnets/probe") and
        re.fullmatch(re.escape(root + "/Microsoft.App/managedEnvironments/acawss-env-") + r"[a-z0-9]{13}", env, re.I),
        "Expected the standalone default acawss network and environment")
environment = resource(env, "2026-07-01")
properties = environment["properties"]
require(properties["environmentMode"] == "Express" and properties["publicNetworkAccess"] == "Disabled",
        "Expected a private-only Express environment")
location = deployment["properties"]["parameters"]["location"]["value"]
require(re.fullmatch("[a-z0-9]+", location) and
        environment["location"].lower().replace(" ", "") == location,
        "Unexpected environment region")
subnet = f"{vnet}/subnets/endpoint"
zone = f"{network}/privateDnsZones/privatelink.{location}.azurecontainerapps.io"

def present():
    items = azure("network", "private-endpoint", "list", "-g", rg)
    require(isinstance(items, list), "Cannot verify endpoint inventory")
    return any(same(item["name"], name) for item in items)

def check_endpoint():
    endpoint = resource(pe, "2024-05-01")
    require(not run_id or (endpoint.get("tags") or {}).get("acawssRun") == run_id,
            "Refusing to use another run’s endpoint")
    item = endpoint["properties"]
    connection, = item["privateLinkServiceConnections"]
    link = connection["properties"]
    require(not item.get("manualPrivateLinkServiceConnections") and same(item["subnet"]["id"], subnet) and
            same(link["privateLinkServiceId"], env) and link["groupIds"] == ["managedEnvironments"],
            "Refusing to touch an unrelated endpoint")
    return link["privateLinkServiceConnectionState"]["status"]

if sys.argv[1] == "off":
    if present():
        check_endpoint()
        azure("network", "private-endpoint", "delete", "-g", rg, "-n", name, write=True)
    require(not present(), "Endpoint deletion not confirmed")
    print("acawss-pe is absent. Public access remains disabled.")
else:
    resource(subnet, "2024-05-01")
    dns = resource(f"{zone}/virtualNetworkLinks/acawss-dns", "2024-06-01")["properties"]
    require(same(dns["virtualNetwork"]["id"], vnet), "Unexpected private DNS link")
    if not present():
        azure("deployment", "group", "create", "-g", rg, "-n", "acawss-endpoint",
              "--mode", "Incremental", "--template-file", "endpoint.bicep", "--parameters",
              f"location={location}", f"environmentId={env}", "runId=" + (run_id or "manual"), write=True)
    require(check_endpoint() == "Approved", "Endpoint not approved")
    records = resource(f"{pe}/privateDnsZoneGroups/default", "2024-05-01")
    config, = records["properties"]["privateDnsZoneConfigs"]
    require(same(config["properties"]["privateDnsZoneId"], zone), "Unexpected private DNS zone")
    print("acawss-pe approved. Recheck the new private IP and DNS from the private client.")
PY
