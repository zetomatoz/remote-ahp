# Desktop validation · December 20, 2026

**Two completed desktop turns on macOS arm64.** VS Code Agents 1.151.1
connected through the NativeAOT client to a standalone VS Code 1.151.0
Agent Host in East US 2. Each run used a separate sandbox and a temporary
ACI management relay. Both used the same private Foundry account.
[Reproduction and cleanup](../trial/README.md)

## What passed

| Check | Observed result |
| --- | --- |
| Ingress controls | Missing and invalid Entra credentials returned 401. A valid Entra identity without the host credential returned 403. |
| Model registration | AHP 1.2.0 discovered the private GPT-5 nano deployment. |
| Desktop | Signed-out profile, ACA Agent, remote `/workspace`, Copilot, ACA private nano and manual permissions. |
| Tool | One Allow Once approval per turn for `dotnet test --no-restore --filter AnonymousGet`. |
| Answer | Both turns identified `AccessTests.AnonymousGet`, expected HTTP 401, actual HTTP 200 and exit code 1. The fixture deliberately omits authorization. |
| Inference | Each sandbox recorded two allowed HTTPS POSTs to the private account's `/openai/v1/responses` route. |
| Cleanup | Verified removal of both labelled sandboxes, tagged ACI clients, temporary deployments, local host credentials and disposable profiles. The normal editor profile reopened. |

## Editor usage

| Desktop turn | Duration | Input | Cached input | Output |
| --- | ---: | ---: | ---: | ---: |
| Initial port | 39 s | 51,156 | 28,032 | 1,355 |
| Final build | 16 s | 50,817 | 25,344 | 1,079 |

Cached input is a subset of input. The final executable's SHA-256 was
`293f1c86595e3fe979e156006eed81bf15d922a45292ac43e34bf5030535c716`.

The [Foundry request records](../infra/attribution.kql) independently
matched all four calls to the sandbox managed identity with status 200.
Input and output totals matched VS Code for each turn. This verifies
workload attribution. Per-user billing remains unverified.

## Limitations

Early attempts exposed terminal echo, reconnects during desktop use and a
timeout when polling the full root state. The final implementation isolates
the relay's terminal descriptors and keeps the contributing socket open
by draining notifications. Fresh host state was used on retry.

Around the end of the second session, the relay reported a
`FormatException` and VS Code scheduled a reconnect. The UI showed a
completed turn and the expected result. The precise cause of the
disconnect is unresolved. The unrelated GitHub sandbox model picker
also reported a loading error in the signed-out profile.

The trial used a public first hop. Direct corporate routing, live Linux
and Windows sessions, simultaneous users, workstation managed identity,
automatic token rotation and long-running reliability remain unverified.
Earlier experiments are archived in Git at `ca1a8b6`.

## Local verification

The earlier desktop trial build passed 23 checks in [the native CLI suite](../tests/check.cs).
They cover destination rejection, duplicate session entries, incompatible
identity options, missing credentials, redacted argument errors and the
local WebSocket self-test. The Azure trial uses Azure CLI on the Mac and
managed identity on sandbox egress.

The Bicep templates compiled locally. The installed Bicep version emitted
BCP081 for the managed environment and sandbox group API versions in
`infra/main.bicep`. The trial used existing resources. It did not validate
a new foundation deployment.

## Modular client verification

Both macOS arm64 NativeAOT variants passed the [47 CLI checks](../tests/check.cs)
and the loopback self-test. The default variant ships as a single executable.
The broker variant includes an MSAL library. See the [build commands](connect.md#native-build).

The tests start local listeners with synthetic host credentials and check
credential selection, conflicting options and the endpoint JSON. An injected
credential verifies the ACA scope, cancellation, repeated requests and
invalid token handling. A separate local Azure CLI fixture returned a
synthetic token through the native SDK provider.

The desktop turns above predate this refactor. Live sign-in, private ACA
access and Foundry inference have yet to be repeated with the new client.

## Platform checks

| Package | Where it ran | Result |
| --- | --- | --- |
| macOS ARM64 NativeAOT | Apple Silicon Mac | 47 CLI checks passed |
| Linux ARM64 portable | Ubuntu 24.04 ARM64 container | 47 CLI checks passed |
| Linux x64 portable | Ubuntu 24.04 under x64 emulation on the Mac | 47 CLI checks passed |
| Windows x64 portable, standard and broker | Cross-published on the Mac | ZIP contents, checksums and PE architecture verified |

The Linux tests used the packaged executables with networking disabled
apart from loopback. Both processed a fragmented JSON-RPC exchange. The
checks also feed CRLF-terminated host tokens and exercise paths containing
spaces. The Windows self-test checks the endpoint file's access control
list on the target machine.

### GitHub Actions

The [v0.1.0 release build](https://github.com/zetomatoz/remote-ahp/actions/runs/50653221780)
ran on commit `1cf38bf` with the .NET 10 SDK. The
[build workflow](../.github/workflows/clients.yml) ran the CLI suite
against each executable before packaging it.

| Runner | Package | Result |
| --- | --- | --- |
| [Windows x64](https://github.com/zetomatoz/remote-ahp/actions/runs/50653221780/job/156299266787) | NativeAOT, portable, portable with broker | 47 checks passed per package |
| [macOS ARM64](https://github.com/zetomatoz/remote-ahp/actions/runs/50653221780/job/156299267169) | NativeAOT | 47 checks passed |
| [Ubuntu x64](https://github.com/zetomatoz/remote-ahp/actions/runs/50653221780/job/156299267244) | NativeAOT | 47 checks passed |
| [Ubuntu ARM64](https://github.com/zetomatoz/remote-ahp/actions/runs/50653221780/job/156299267242) | NativeAOT | 47 checks passed |

These offline checks exercise credential selection with synthetic input.
A managed Windows VDI trial still needs to verify corporate sign-in,
private DNS and routing, and a real agent turn against Foundry.
