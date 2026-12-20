# Contributor guide

## Local checks

Run from the repository root with Python 3.10+ and uv. Install
wstunnel 11.1.0 to include the real loopback test and the .NET 10 SDK
to run the sample. The local TLS tests use OpenSSL 1.1.1+ with `-addext`. These checks require no Azure sign-in.

```sh
uv run --no-project --with pytest --with "websockets>=16,<17" python -m pytest -q
uv run --no-project --with ruff ruff check .
(cd experiments/private-ingress && uv run --no-project --with certifi --with websocket-client python -B -m unittest discover -q)
bash experiments/private-ingress/sample/scripts/check.sh local
uv build
```

The package tests run the [SSH examples](connect.md#configure-ssh) against
the [session map](sessions.md) with the network mocked. When changing the
proxy, also check the [standalone client](../experiments/private-ingress/ssh-client.bicep)
that embeds the same Python module.

## Live trials

Start with the [AHP end-to-end test](../experiments/private-ingress/AHP.md)
for the default adapter. It calls the shipped CLI from inside the VNet.
The tests under `tests/` exercise authentication, loopback forwarding,
reconnects and failure handling without provisioning cloud resources.

Use a dedicated test environment. Check scope, permissions, cleanup
and cost before deploying. Start with the [platform guide](platform.md).
The [validation record](architecture.md#validation-record) links each result
to its runbook. Record the client location, identity, private and public
network segments, negative checks and retained resources for any new run.

## Mac trial outside the private network

For AHP use the [explicit desktop option](../experiments/private-ingress/AHP.md#optional-desktop-trial). The diagram below shows the earlier SSH trial.

![The Mac reached a temporary Azure client over a public management connection. Only the final segment into ACA used Private Link.](mac-to-aca.svg)

The test Mac lacked private DNS and routing. It opened an encrypted
connection over the public Azure Container Instances (ACI) management
endpoint. The temporary client inside the VNet ran wstunnel with its
managed identity. SSH still authenticated the developer to the container.

This opt-in relay is specific to the [Mac reproduction steps](../experiments/private-ingress/MAC.md).
Do not use it under a policy that forbids public endpoints. On a privately
routed workstation, follow the [direct client guide](connect.md).
