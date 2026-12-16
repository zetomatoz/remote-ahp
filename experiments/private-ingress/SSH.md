# Private SSH into a .NET container on ACA Sandboxes

**The SSH transport passed in East US 2 on December 15, 2026.** A private
Azure Container Instance (ACI) reached OpenSSH **inside a nested .NET container**
on the `azure-dev` sandbox disk. Docker started the child from the image
declared in the [sample](sample/.devcontainer/devcontainer.json). This was
a manually started child, with the sample mounted read-only. VS Code did
not create it. The test account cannot run an interactive editor.

![The managed identity client uses Private Link and Entra to reach restricted wstunnel and loopback SSH inside the nested .NET container.](../../docs/ssh-path.svg)

**Scope of isolation.** No public SSH listener, Microsoft Dev Tunnel or ACA exec
stream carried the SSH data. The VNet client resolved the sandbox name only
to the approved endpoint IP and connected to that IP, verifying TLS against
the original hostname. No NAT gateway or default outbound access was set on
the probe subnet. The group and Express environment both had public access
disabled. These checks establish the private service route tested. They do
not constitute a packet capture or a test from a corporate workstation.

Provisioning, sandbox management, bootstrap file transfers, package and image
downloads used separate service endpoints. Those operations can require
public endpoints. The ACI client used its local managed identity endpoint.
Human Entra sign-in and renewal can require public identity services.
[Microsoft Dev Tunnels](https://learn.microsoft.com/en-us/azure/developer/dev-tunnels/security)
uses a separate public relay. An ACA private endpoint gives it no private
route. Repository egress design remains deferred.

## Results

| Check | Observed |
| --- | --- |
| Private DNS and TLS | Matched the endpoint IP. No public fallback. Local loopback tests also rejected mismatched names and untrusted certificates. |
| No bearer, then an invalid bearer | HTTP 401 for each request to the upgrade path |
| Valid Entra identity and a different SSH key | OpenSSH denied public-key authentication |
| Valid identity, matching key and pinned host | Non-root `acaprobe` user. Its hostname and mount namespace matched the child and differed from the sandbox host. |
| Reconnect and binary integrity | 1 MiB of random input returned byte for byte over a fresh SSH session |
| Another connection, offline .NET 10 build | SDK 10.0.404, zero errors or warnings. In-process HTTP checks returned 401, 401 and 200. No sample web port was exposed. |

The initial test failed before key exchange with an invalid SSH banner.
wstunnel 11.1.0 needed `--websocket-mask-frame` at **both ends** for this
configuration. A fresh key and matching flags passed. The earlier
[echo trial](README.md) separately exercised 65 seconds of idle time.
A valid but disallowed Entra principal, expiry mid-session, human conditional
access and a long interactive session remain untested.

### Repeatability

A second, unpaced 1 MiB echo stalled midway and disconnected with a broken
pipe after successful authentication. The first full echo had passed. The
root cause is unresolved. The client now uses two worker threads, runs the
build independently first, then checks 64 paced exchanges of 16 KiB and
a separate unpaced 1 MiB burst. Both must pass. This tests reconnects and
bulk traffic but cannot predict the behavior of a full editor session.

One subsequent setup returned a Docker container-name conflict during
a long remote operation. [start-child.sh](start-child.sh) takes a one-time
lock and records the result for the operator to poll. A retry cannot start
a second child in that sandbox. The trial removed its own endpoint and
sandbox on both failures.

**Final automated run passed** from the local checkout. The fresh private
client rejected missing and invalid tokens and the wrong SSH key, then
reconnected for the build and each transfer. The .NET child matched the
expected hostname and mount namespace. Both the paced and unpaced 1 MiB
checks passed and ACI exited 0. This is one successful complete run with
the revised settings. The script exited 0 and a fresh Azure inventory
showed zero trial sandboxes, zero ACI clients, zero private endpoints and
disabled public access on the new environment and group. Further soak testing is needed before relying on
sustained, simultaneous traffic.

## Run with an existing resource group

Use an approved non-production subscription and a region supporting
[Sandboxes](https://sandboxes.azure.com/docs/sandboxes/regions) and
[Express environments](https://learn.microsoft.com/en-us/azure/container-apps/express-overview).
The [sandbox private endpoint link](https://sandboxes.azure.com/docs/sandboxes/private-endpoints)
is permanent for a sandbox group. Use a **new sibling**. Do not attach an
existing sandbox group, enable public access, or run `cleanup.sh` on a shared RG.

Prerequisites are Bash, Python 3.10+, curl, shasum, Azure CLI with Bicep and
the standalone ACA CLI. The tested versions are in the [echo runbook](README.md).
Use the active signed-in account in the target subscription. Resource creation
permissions must cover Microsoft.App, Microsoft.Network, Microsoft.ManagedIdentity
and Microsoft.ContainerInstance. The operator needs SandboxGroup Data Owner
on the **new** sandbox group. Set `GRANT_OPERATOR=yes` only if authorized to
assign this role to yourself at that scope. The test identity has no Azure RBAC
assignment. Its object ID is allowed only by the temporary port policy.

```bash
cd experiments/private-ingress
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export RG='<approved existing resource group>'
export REGION=eastus2
# Only for the first deployment in a fresh namespace.
GRANT_OPERATOR=yes bash foundation.sh --deploy
# On repeat runs start here, with SUBSCRIPTION and RG exported.
bash ssh-trial.sh --run
```

- [foundation.sh](foundation.sh) deploys [main.bicep](main.bicep) incrementally.
  It reserves `acawss-*`, a new VNet (`10.203.0.0/16`), two /27 subnets,
  a private DNS zone and link, a private Express environment, a new sandbox
  group and a [probe identity](client-identity.bicep). It checks the private
  endpoint before creating the group and removes the endpoint on exit.
  The live foundation was built in stages. The wrapper is for a new setup.
  Confirm name and IP range availability first. Allow time for RBAC propagation.
- [ssh-trial.sh](ssh-trial.sh) expects that standalone foundation and **one
  run at a time**. It restores only the endpoint and its DNS records through
  [endpoint.bicep](endpoint.bicep), launches a labelled [temporary sandbox](ssh-sandbox.yaml)
  and [private client](ssh-client.bicep), then checks the client exit code
  and result. Use a terminal that can stay connected through cleanup.
- The sandbox allows only Ubuntu and Microsoft image hosts for setup and
  returns to default deny. APT uses the sandbox inspection CA for the Ubuntu
  archive and checks package signatures. The Linux [wstunnel archive](https://github.com/erebe/wstunnel/releases/tag/v11.1.0)
  is SHA-256 checked on the operator machine, sandbox and ACI client.
  A one-time [bootstrap](bootstrap.py) serves only this public archive
  behind the same private Entra gate before replacing itself with wstunnel.
- [ingress.py](ingress.py) creates exactly one [HTTP port](https://sandboxes.azure.com/docs/sandboxes/sandbox/ports)
  and verifies [Entra authentication](https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth)
  before starting the service. The allowed tenant and principal are checked
  on readback. Neither the bootstrap nor wstunnel validates JWTs by itself.
  Never expose the fixture directly. Keep the sandbox single-purpose.
- Each trial generates separate Ed25519 keys on the two machines. Only public
  keys cross via the authenticated operator APIs. The SSH client pins the host
  key. The [proxy](../../aca_tunnel/providers/wstunnel.py) sends an Entra bearer via an unlinked 0600
  descriptor. No token goes into command-line arguments, Bicep or SSH config.
  The [wstunnel policy](restrictions.yaml) permits only forward TCP to
  `127.0.0.1:2222`. [sshd](sshd_config) permits only three fixed commands,
  no password, root, forwarding or terminal. No SSH key remains after teardown.

## Packaged client

The [default SSH adapter](../../README.md#connect-the-host-alias-to-your-wrapper)
is also the source Bicep embeds in the one-shot client. The earlier
`ssh_proxy.py` checkout command still delegates to that same code. Only the
live test fixtures and deployment scripts reside here. The live trial
predates packaging. The new selector has been checked locally.

## Local verification

Run the checks from this directory. The binary regression requires
wstunnel 11.1.0 in PATH. The other tests only need Python, plus a local
.NET 10 SDK for the sample. The ACI trial downloads its own pinned
wstunnel archive and needs no locally installed SSH daemon.

```bash
python3 -B -m unittest discover -v
(cd ../.. && python3 -B -m unittest discover -s tests -p test_wstunnel_proxy.py)
bash sample/scripts/check.sh local
for f in *.bicep; do az bicep build --file "$f" --stdout >/dev/null || exit 1; done
```

The experiment's 16 local tests passed on macOS. Six additional loopback
runs echoed 1 MiB each through the real client and server. The original
repository suite passed 80 tests. Two pre-existing OpenSSH integration
fixtures failed with a macOS BSM audit-session error on both the working
tree and unmodified commit `ee4a44d`. No system SSH settings were changed.

## Cost and recovery

With the private endpoint absent, no sandbox instances and no client running,
the expected recurring item is one [private DNS zone](https://azure.microsoft.com/en-us/pricing/details/dns/)
at about **$0.50/month** plus DNS queries. Check the first posted costs.
The [East US 2 retail catalog](https://prices.azure.com/api/retail/prices?%24filter=armRegionName%20eq%20%27eastus2%27%20and%20%28serviceName%20eq%20%27Container%20Instances%27%20or%20serviceName%20eq%20%27Azure%20Container%20Apps%27%29)
lists a $0.10/hour [ACA private endpoint charge](https://learn.microsoft.com/en-us/azure/container-apps/private-endpoints-with-dns#billing).
Add roughly $0.01/hour for [Private Link](https://azure.microsoft.com/en-us/pricing/details/private-link/).
Together this is about **$81.84 over 31 days** before compute. A one-core,
1 GB ACI is about $0.045/hour. The sandbox uses 2 vCPU and 4 GiB during
the trial. Compute, storage, transfer, DNS, taxes and any credits are separate.
Use the [budget setup](README.md#cost-and-teardown) and review actual costs.
[Azure alerts](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets)
can lag by more than a day and cannot enforce a spending ceiling.

On ordinary exit the trial deletes its tagged ACI, labelled sandbox and
endpoint. A machine crash, an interrupted deployment or a lost Azure session
can prevent local cleanup. The sandbox has a 15-minute idle policy and
a 24-hour auto-delete setting. Those policies do not cover the endpoint.

1. Check the printed run ID, the matching ACI tag `acawssRun` and sandbox
   label `trial`. Inspect just those objects. Never delete the shared RG.
2. Confirm no active trial owns the endpoint. Use `bash endpoint.sh off`
   with the same exported subscription UUID and RG. It verifies the deployment,
   subnet and target, then checks deletion. If the initial network deployment
   failed before producing outputs, inspect the partial resources manually.
3. Verify `acawss-pe` and the run's ACI are absent, the dedicated sandbox
   group is empty and both public access settings are still disabled.
   Keep the foundation for the next session. Standalone `bash endpoint.sh on`
   starts hourly charges and does not schedule removal.

## Workstation and Agents acceptance still required

For Agents using a temporary client, see the [separate Mac trial](MAC.md).
This section describes the fully private workstation route.

The Mac failed the private DNS check and had only a default route to the
endpoint. No workstation bearer was sent. First provide a private route
and private DNS from an authorized workstation, or a private workstation
already inside the VNet. A public VPN endpoint would need separate review
under a no-public-network policy. Use the [existing network parameters](README.md#run-from-a-corporate-workstation)
for a corporate **echo** trial. The SSH script deliberately uses its own
standalone VNet and ACI identity. It does not change corporate network access.

The [installed Agents window](https://code.visualstudio.com/docs/agents/run/remote-agent-sessions)
documents SSH hosts. An editor trial would require a separate operator policy,
a pinned host key, a real developer account, a writable workspace, and a
review of the commands and forwarding needed by VS Code. Use a separate
SSH config with the proxy below and a newly verified endpoint address.
Do not reuse the test key or relax restrictions on the probe account.

```text
ProxyCommand /absolute/path/to/aca-tunnel --host <verified-sandbox-FQDN> --ip <verified-PE-IP>
```

First confirm Remote – SSH and Agents can each use the proxy and start
their server or agent inside an already running child. To test
[VS Code-managed Dev Containers](https://code.visualstudio.com/docs/agents/run/dev-containers),
connect separately to the sandbox **host**, verify engine access, and have
VS Code create or reopen the sample via the devcontainer definition. Check
child identity, a build, an agent edit and a reconnect. This proof grants
neither Docker socket access nor shell access to the probe account.
If a client ignores ProxyCommand or startup fails, retain the SSH result
and report the editor test separately. Do not silently route through the
public relay or the ACA exec API.
