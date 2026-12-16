# Where the transports came from

## Private wstunnel proxy

The default SSH [ProxyCommand](../aca_tunnel/cli.py) uses the
[private ingress proxy](../aca_tunnel/providers/wstunnel.py) developed for
the [.NET trial](../experiments/private-ingress/SSH.md). It launches an
external [wstunnel 11.1.0](https://github.com/erebe/wstunnel/tree/v11.1.0)
client. The [ACI template](../experiments/private-ingress/ssh-client.bicep)
embeds that same Python module as a standalone script for the trial.

The two historical sources below apply to **ACA streaming exec**. That
transport remains available through `--transport aca-exec` and the existing
Python command APIs.

## Verified branch source

The `no-devsy` branch of [zetomatoz/devsy-provider-aca-sandboxes](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/tree/672d85e596c71fb01b2a370347dddbda49e65d01)
resolved to `672d85e596c71fb01b2a370347dddbda49e65d01` at extraction.
Local commit `25aaa66` preserves the three files under [aca_exec](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/aca_exec/transport.py)
and the MIT [license](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/LICENSE) byte for byte. Their Git blob IDs
matched the pinned GitHub files. The two [upstream bridge tests](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/tests/test_bridge.py)
now run the same module via `aca_exec.bridge` in place of the forwarding
module `devsy_aca.bridge`.

The launcher [calls run_command](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/no-devsy/aca_remote.py#L78-L83)
with a namespace, sandbox ID, credential and command. It owns the
[choice of container and SSH command](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/no-devsy/aca_remote.py#L326-L339).
The reusable part is the [transport](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/aca_exec/transport.py) and
[remote bridge](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/aca_exec/bridge.py). No upstream workspace was copied.

## Recovered prototype source

The earlier local `aca-connect` v0.2.0 was identified as `2cce04b`.
Its original Git object, bundle and source archive were unavailable.
Local commit `51b5c72` records the recoverable transport files before the
rename. **Exact agreement with that prototype commit remains unverified.**

- Complete prior file reads and recorded edits supplied `core.py`,
  `providers/aca.py`, `providers/__init__.py`, `bridge.py` and `transport.py`.
  The package initializer came from recorded source and version edits.
  Only the target definition, imports and API version were taken from configuration.
- Recorded source and patches supplied the core, adapter and integration tests.
  The final prototype bridge test file was unavailable. The port uses an
  earlier complete test snapshot with updated imports and process checks.
- Local packaging, these notes, compatibility checks and the 1 MiB loopback
  test were added for this extraction. See [NOTICE](../NOTICE) and [LICENSE](../LICENSE)
  for both lineages.

To compare the two snapshots locally, inspect the original path in each commit.

```sh
git show 25aaa66:aca_exec/transport.py
git show 51b5c72:aca_connect/providers/aca.py
git show 51b5c72:aca_connect/core.py
git diff 51b5c72:aca_connect/bridge.py HEAD:aca_tunnel/bridge.py
```

If the original prototype becomes available, compare its
`src/aca_connect/` transport files against `51b5c72:aca_connect/` first.
Check the final bridge tests separately before claiming exact parity.

## Reconciliation

| Concern | Decision |
| --- | --- |
| Reuse | The prototype's [stream core](../aca_tunnel/core.py) owns byte forwarding, readiness, partial writes, cancellation and exit validation. The [adapter](../aca_tunnel/providers/aca.py) owns ACA authentication, WebSockets and framing. |
| Existing callers | Keep [aca_exec.transport](../aca_exec/transport.py) and [aca_exec.bridge](../aca_exec/bridge.py) as forwarding modules. Default a missing API version to the branch's `2026-02-01-preview`. Honor an explicit prototype target version. |
| Handshake | Both ends use the branch marker `DEVSY_ACA_BRIDGE_READY_V1`. The prototype used `ACA_CONNECT_BRIDGE_READY_V1`. The client sends its matching bridge on each connection. |
| EOF | After a complete `closeStdin` frame, a pipe writer may close while the child still produces output. Allow that child to finish. The unadjusted prototype treated this pipe close as a disconnect and could exit 125. A raw PTY hangup still cancels the command. |
| Stream requirements | Keep the prototype's cancellable input restriction. A custom reader with only `read()` could work on the branch. Here it needs a dedicated POSIX descriptor or buffering into `BytesIO`. Output writers must return byte counts. |
| Error handling | Retain bounded frames, strict child status checks and an overall readiness deadline. Callers should avoid relying on the branch's exact exception text. |

## What the evidence covers

### Private ingress

The [East US 2 trial](../experiments/private-ingress/SSH.md#results)
used OpenSSH from a private Azure Container Instance with a managed
identity. ACA returned HTTP 401 for missing and invalid bearers. With a
valid bearer, SSH rejected the wrong key. The correct key reached a
restricted account inside a manually started .NET child, where the
client verified container identity, a build and binary transfers.

An earlier unpaced transfer stalled. The [final run](../experiments/private-ingress/SSH.md#repeatability)
passed both paced and unpaced 1 MiB exchanges. The cause of the stall
remains unresolved. This evidence covers the original standalone proxy.
The [private pair](../experiments/private-ingress/PAIR.md) later exercised the named CLI
from source. The [Mac trial](../experiments/private-ingress/MAC.md) tested
Agents using a temporary public management connection. Direct private
workstation routing, a human ingress identity and editor-managed container
creation remain separate tests.

### ACA streaming exec

The [original branch's Azure validation](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/no-devsy/validation.md#L11-L34)
records a 1 MiB binary round trip, stdin EOF, distinct stderr, exit 7,
OpenSSH over stdio, no ingress, resume, reconnect and 100-second quiet
sessions. The [editor retest](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/no-devsy/validation.md#L61-L71)
used 15-second SSH keepalives after a heartbeat timeout. The caller owned
those settings. These observations apply to that upstream setup only.

The standalone tests exercise the core, malformed frames, real subprocesses,
the packaged bridge protocol and loopback OpenSSH with disposable keys.
The [loopback fixture](../tests/test_transport_integration.py) supplies fake
credentials and substitutes a local plain WebSocket for Azure's TLS connection.
It checks all 256 byte values repeated to 1 MiB, stderr and status 7.
The separate SSH test checks 64 KiB, binary stderr and status 37.
An inner SSH login terminal can require privileges unavailable to the test user.

A separate packaging check loaded the pinned launcher's unmodified `run_remote`
function with the installed wheel in an isolated interpreter. Using the same
local fixture and a fake token, it reproduced the upstream payload hash,
separate stderr and exit 7. The checkout of the original `aca_exec` package
was outside the import path for this check.

Live Entra authentication for exec, Azure's API and PTY behavior, corporate
proxy compatibility, long idle sessions and editor reconnection remain to
be tested with this package's exec adapter. See the
[controlled comparison](transports.md#controlled-comparison).
