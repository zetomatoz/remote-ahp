# Desktop validation

## Public endpoints

**The [default demo](../demos/vscode-aca/) passed end to end on December 21,
2026.** A signed-out VS Code Agents profile on macOS connected to a fresh
East US 2 ACA sandbox. Copilot CLI used `gpt-5-nano` on public Foundry and
ran the approved command once in `/workspace`.

### What the operator approved

With manual permissions enabled, the operator selected **Allow Once** for
the following command.

```sh
dotnet run --no-build -- --treenode-filter '/*/*/*/AnonymousGet'
```

The [fixture](../demos/shared/fixture/AccessTests.cs) deliberately allows
anonymous access to `/report`. The test expects HTTP 401 and receives 200.
Copilot correctly identified `AccessTests.AnonymousGet`, both status codes,
the assertion at `AccessTests.cs:19` and exit code 2. VS Code showed one
terminal invocation and a completed session. The failed assertion is the
expected outcome of this demo.

### Network and inference evidence

| Check | Observed result |
| --- | --- |
| Public route | The unlinked sandbox group used regional `adcproxy.io` ingress. Foundry had public access enabled, local keys disabled and no private endpoints. No customer VNet, private DNS or ACI relay was needed. |
| Access controls | Missing and invalid Entra bearers each returned 401. A valid bearer without the host token returned 403. |
| Model | The demo bridge registered `gpt-5-nano` over AHP 1.2.0. The picker label **ACA private nano** is shared by both network variants. |
| Requests | ACA recorded two allowed POSTs to `/openai/v1/responses`. Foundry recorded two model requests during the single tool turn. |
| Tokens | Foundry reported 51,413 input and 1,944 output tokens, 53,357 total. |
| Cleanup | The controller removed the sandbox and host key. The temporary Azure resource group, VS Code profile and local run directory were confirmed absent. |

The dedicated account started at zero requests. No direct probes ran during
this turn. The sandbox egress rule supplied a user-assigned managed identity.
Aggregate metrics cannot identify the caller. Confirming its object ID in
[Foundry request logs](../infra/attribution.kql) remains open for the public path.

An earlier smoke test used a separate sandbox and account. Its two direct
Responses requests are excluded from the counts above.

## Private networking · December 20, 2026

**Two completed desktop turns on macOS arm64.** VS Code Agents 1.151.1
connected through the NativeAOT client to a standalone VS Code 1.151.0
Agent Host in East US 2. Each run used a separate sandbox and a temporary
ACI management relay. Both used the same private Foundry account.
[Reproduction and cleanup](../demos/vscode-aca/private-networking/README.md)

The recorded desktop demos used xUnit. Their commands and exit codes are
historical. The [current TUnit demo](../demos/vscode-aca/private-networking/README.md) returns exit code 2
for the same deliberate assertion failure.

The [default public demo](../demos/vscode-aca/) has separate offline checks.
[Provisioning tests](../tests/RemoteAHP.IntegrationTests/Demo/ProvisioningTests.cs)
resolve real staged files from the documented directory and simulate Azure for
both paths. Public mode rejects private networking dependencies, anonymous
ingress, incorrect principals and unexpected domains. Live results below
apply to the earlier private setup only.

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

The demo used a public first hop. Direct corporate routing, live Linux
and Windows sessions, simultaneous users, workstation managed identity,
automatic token rotation and long-running reliability remain unverified.
Earlier experiments are archived in Git at `ca1a8b6`.

## Running checks from this checkout

Run these commands from the repository root with the .NET 10 SDK. The first
runs the offline TUnit suite. The second selects just the CLI cases.
The third verifies the intentional demo failure in an isolated workspace.

```sh
dotnet test --solution RemoteAHP.slnx
dotnet test --project tests/RemoteAHP.IntegrationTests --treenode-filter '/*/*/CliTests/*'
bash tests/demo-fixture.sh
```

By default, the solution skips the demo failure and the [standalone Agent
Host test](#standalone-agent-host). The integration suite uses the client
built by the project reference. Follow the [native build instructions](connect.md#native-build)
to test the packaged client instead. The bridge test starts the packaged
executable and checks a fragmented JSON-RPC round trip. The Foundry
registration fixture runs locally without inference. The ACI relay and
live ingress checks now live in the separate [demo client](../demos/shared/aca/Bridge/).

On macOS ARM64, the refactored CLI passed 68 checks. The bridge extracted
from the VSIX passed the external WebSocket round trip and all six extension
tests. A local VS Code Agent Host negotiated AHP 1.2.0, answered a ping and
returned three agents with Azure credentials disabled. The demo controller
also completed setup, evidence collection and cleanup with simulated Azure
CLI responses. These checks did not exercise live ACA or Foundry.

The results below describe earlier builds. New packages omit the old
self-test and relay options. Replace the old ACI setting
with the [demo executable override](../demos/vscode-aca/private-networking/README.md#testing-through-the-vs-code-extension)
only for off-network development.

## Measuring C# coverage

From the repository root run `bash scripts/coverage.sh` with the .NET 10 SDK,
Python 3.10 or newer and Bash. The script runs the managed unit and integration
tests plus isolated demo commands. No Azure credentials are needed. Use Linux
with loopback port 443 available for the full file-descriptor relay scenario.
The macOS run checks the relay DNS guard and skips the Linux adapter exchange.

GitHub Actions collects coverage once, then checks production, demo and
overall thresholds in separate steps. Each step reports its own result in
the job summary, even if another scope falls below its threshold.

Open `TestResults/coverage/production.html` for the client or
`TestResults/coverage/demo.html` for the demo controller and transport.
The combined report remains at `TestResults/coverage/index.html`. All three
reports include annotated source. GitHub Actions publishes them alongside
the combined Coverlet JSON and Cobertura XML in `remote-ahp-coverage`.
The report counts a source line or branch once even when the same file is
compiled into two programs. Raw assembly totals count both copies of
`DemoCommand.cs`. The intentional failure fixture and test code are excluded.
The separate platform jobs exercise the shipped executables.

| Scope | Minimum lines | Minimum branches |
| --- | ---: | ---: |
| Client | 95% | 90% |
| Demo controller, shared commands and demo.cs | 85% | — |
| Demo bridge and relay.cs | 80% | — |
| All application code | 90% | — |

Change the floors in [coverage-report.py](../scripts/coverage-report.py) as
coverage improves. The job checks unrounded results and fails if an application
assembly is missing.

## Local verification

The earlier desktop demo build passed 23 checks in [the native CLI suite](https://github.com/zetomatoz/remote-ahp/blob/3579dfe86f76cdc9d22f4545276b332b23b5615d/tests/check.cs).
They cover destination rejection, duplicate session entries, incompatible
identity options, missing credentials, redacted argument errors and the
local WebSocket self-test. The Azure demo uses Azure CLI on the Mac and
managed identity on sandbox egress.

The Bicep templates compiled locally. The installed Bicep version emitted
BCP081 for the managed environment and sandbox group API versions in
`infra/main.bicep`. The demo used existing resources. It did not validate
a new foundation deployment.

## Modular client verification

Both macOS arm64 NativeAOT variants passed the [47 CLI checks](https://github.com/zetomatoz/remote-ahp/blob/3579dfe86f76cdc9d22f4545276b332b23b5615d/tests/check.cs)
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
A managed Windows VDI demo still needs to verify corporate sign-in,
private DNS and routing, and a real agent turn against Foundry.

## Standalone Agent Host

On Apple Silicon with .NET 10 and VS Code installed, [build the native
bridge](connect.md#native-build) from this checkout. The [headless test](../tests/RemoteAHP.EndToEndTests/)
uses the VS Code CLI to start a separate Agent Host bound to loopback.
The CLI may download a matching server on first use. No tunnel, IDE window,
Azure session or model credentials are required.

```sh
REMOTE_AHP_EXE="$PWD/dist/osx-arm64/remote-ahp" \
  REMOTE_AHP_AGENT_HOST="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code-tunnel" \
  dotnet test --project tests/RemoteAHP.EndToEndTests
```

The test starts a new host with a temporary token, launches the bridge
with a direct URL and `--auth token --stdio`, and connects a .NET WebSocket
client to the returned endpoint. It sets an invalid Azure credential
selector for the bridge to catch accidental Azure initialization.
It stops the child processes and removes the temporary test directory.

On macOS ARM64 with VS Code 1.151.1, the client negotiated AHP 1.2.0,
received a ping response and found three agents in the root subscription.
The agent count depends on the host. This covers protocol interoperability
through discovery. No model turn, tool approval or remote TLS deployment
was exercised.

The v0.2.0 native build also passed 66 offline CLI checks. Its self-test
checks anonymous, bearer and URL-encoded host-token handshakes on loopback.
The release results above refer to v0.1.0.

## Remote - AHP extension 0.1.0

The packaged VSIX ran in VS Code 1.151.1 on Apple Silicon with the
v0.2.0 native bridge. **Remote-AHP: Connect to Host...** selected the
demo alias. The bridge verified all three ingress denials, registered
the private Foundry model and opened an upstream WebSocket from the
automatically launched Agents window.

Desktop automation could address only the first VS Code process. For the
interactive portion we copied the generated connection settings into the
disposable controller profile and opened Agents there. This second client
connected to the same extension-managed bridge. We verified both fixture
files in `/workspace`, Copilot, **ACA private nano** and manual permissions.
After one approval for `dotnet test --no-restore --filter AnonymousGet`,
the agent reported `AccessTests.AnonymousGet`, expected 401, actual 200,
exit 1. Sandbox egress recorded two allowed Foundry Responses POSTs.

The status bar disconnect stopped the bridge and removed the generated
settings. Cleanup removed the test profiles, sandbox, ACI relay and demo
deployment. This run used the public ACI management hop. Direct private
workstation routing and the Windows and Linux extension UI remain untested.

## Bundled VSIX 0.2.0

On Apple Silicon, VS Code installed the `darwin-arm64` package in a fresh
profile. The installed executable retained its execute permission and
matched the staged NativeAOT binary byte for byte. Its self-test and the
extension's discovery and shutdown test passed with an empty PATH.
All six extension tests and 66 native CLI checks passed.

The [standalone test](#standalone-agent-host) used that installed binary
to negotiate AHP 1.2.0, ping the local VS Code Agent Host and discover
three agents. This test exercised the packaged bridge without a separate
CLI installation.

### Live private ACA and Foundry demo

On December 20, 2026, we installed the Apple Silicon VSIX in a clean
VS Code profile with no other extensions and no `remoteAhp.executable`
override. The log confirmed startup of the bundled bridge, the three
ingress denials (401, 401, 403), private model registration and an
upstream WebSocket from the extension-launched Agents window.

Desktop automation could control only the first VS Code process. We
copied the generated connection settings into the disposable controller
profile and opened a second Agents window there. It used the same bridge
and temporary ACI management relay. We verified the two fixture files
under `/workspace`, Copilot, **ACA private nano** and manual permissions.

One **Allow Once** approval ran `dotnet test --no-restore --filter AnonymousGet`.
The 29-second turn reported the intentional failure in
`AccessTests.AnonymousGet`, expected HTTP 401, actual 200 and exit code 1.
Sandbox egress recorded two allowed Foundry Responses POSTs. Disconnect
stopped the bridge and removed the generated settings. Teardown verified
removal of the relay, sandbox and demo deployment. We deleted both test
profiles. See the [demo instructions](../demos/vscode-aca/private-networking/README.md#testing-through-the-vs-code-extension).
