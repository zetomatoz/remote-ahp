# Desktop validation

## Azure CLI authentication in 0.7.0

The [packaged tests](../extensions/vscode/test/sandboxes.test.cjs) simulate the local `az` process and Azure endpoints in both editions. They exercise the profile preference and one-sandbox choice, creation through the real SDK pipeline, repeated WebSocket connections, disconnect, extension reload, reuse of the saved host key and verified deletion. A loopback server checks the upstream Authorization header and host key and echoes a JSON-RPC message on both connections. No Microsoft provider callback is allowed on the CLI path. Failure tests cover switched accounts, a different subscription, invalid token metadata, cancellation during sign-in, rollback and recovery.

A **read-only Azure check** used both 0.7.0 builds with a simulated editor and a real Azure CLI user session on macOS. The extension obtained the ingress and sandbox management tokens, read the signed-in user from Graph and read an existing East US 2 group from Azure Resource Manager. The check declined creation at the approval prompt. A live resource write, WebSocket connection and reconnect through this path remain to be tested separately with the [walkthrough](../extensions/vscode/docs/sandboxes.md).

## Sandboxes in 0.6.0

The [Sandboxes tests](../extensions/vscode/test/sandboxes.test.cjs) exercise both extracted VSIX files. They use the real bundled ACA library, Azure SDK and bootstrap assets with a simulated VS Code API and HTTP endpoints. They cover approval, public and private network choices, optional Foundry, separate token scopes, changed accounts, key storage, reconnect after reactivation, cancellation, cleanup and ownership mismatch. The Insiders reconnect test opens a real loopback WebSocket and checks the attempted upstream upgrade. The simulated upstream ends the request there.

**Live validation is pending for editor provisioning.** The 0.5.0 trials below used the standalone operator for creation. To validate the new flow with approval, follow the [manual Sandboxes walkthrough](../extensions/vscode/docs/sandboxes.md) on a disposable group, verify a real AHP session, reload and reconnect without a file import. Delete the sandbox and verify that the original group and its other resources remain intact.

## Public endpoints

On December 22, 2026 (UTC), **the packaged 0.5.0 extension reconnected after the source key was deleted**. VS Code 1.151.1 on macOS connected to a disposable, public, Entra-protected ACA sandbox in East US 2. The installed extension bundle matched the local VSIX byte for byte.

| Check | Observation |
| --- | --- |
| Setup | The [TypeScript provisioning library](../packages/aca-provisioning/) used the Azure Sandboxes SDK to create the sandbox, stage Agent Host and the [Node fixture](../demos/shared/fixture/anonymous-get.mjs), install the host key and verify the port policy. |
| Microsoft sign-in | VS Code acquired ingress tokens using a temporary single-tenant public client with individual delegated consent. Azure CLI handled management only. |
| First connection | Imported the assignment once and selected **demo**. The extension logged a saved key read, a Microsoft token from VS Code and a successful upstream connection. |
| Remote execution | Copilot CLI with Foundry `gpt-5-nano` ran `node anonymous-get.mjs` once in `/workspace` with one manual approval. The intentional failure expected HTTP 401, received 200 and exited with code 2. |
| Reconnect | Confirmed `host.key` was absent and `sessions.json` remained. Disconnected, reloaded the editor window and selected **demo**. VS Code read Secret Storage and provided the ingress token again. The upstream connection succeeded without a key prompt. |
| Continuity | The session and chat IDs matched. The restored turn had a different ID, so the test checked the original prompt and tool output. The follow-up recalled 401, 200 and 2 with zero tool calls. |
| Inference | The sandbox recorded three allowed HTTPS POSTs to the Foundry Responses route. Billing and caller attribution require separate evidence. |
| Cleanup | Forgot the assignment, cleared the test client preferences and kept Microsoft signed in. Confirmed removal of the demo group, local run directory, app registration, service principal and delegated grant. The Microsoft ingress service principal remains. |

**How the test ran.** The [operator](../demos/vscode-aca/src/demo.ts) needed two Azure CLI fixes. The signed-in user lookup rejects `--subscription`, and management token requests accept only one of `--subscription` and `--tenant`. A temporary runner checked ownership, the deployed model and empty sandbox inventory before resuming on the same foundation. The standard `./demos/vscode-aca/run down` command completed cleanup.

The packaged extension handled import, sign-in, bridge startup, disconnect, reload and reconnect in VS Code. An AHP test client sent both turns through that bridge because the isolated Agents window was inaccessible to the UI driver. The default worktree session failed before executing any tool. The [reproduction guide](../demos/vscode-aca/) uses folder isolation.

The December 21 development build trial separately verified key reuse after a workstation restart. That tenant rejected the default VS Code client with AADSTS65002. See [Microsoft sign-in](../extensions/vscode/docs/setup.md#microsoft-sign-in) for the dedicated client setup.

## Insiders VSIX

### Live public ACA demo

On December 22, 2026 (UTC), **Remote - AHP Insiders 0.5.0 reconnected without a host key prompt**. Both turns ran in the actual Agents window on macOS ARM64, using a disposable VS Code 1.152.0-insider profile (build `c8a9e84ff2ee`). The installed entry point matched the packaged VSIX byte for byte.

1. The [TypeScript operator](../demos/vscode-aca/) provisioned public, Entra-protected ACA ingress and Foundry in East US 2. The first sandbox failed during setup and was removed. A fresh run succeeded with temporary diagnostics that reported setup phases. Azure CLI handled management only.
2. In [Insiders Agents](../extensions/vscode/docs/insiders.md), the extension imported **demo** once. On both connections it read the host key from Secret Storage, obtained ingress tokens through VS Code Microsoft sign-in with an individually authorized single-tenant client, registered the bridge in memory and connected to Agent Host.
3. Copilot CLI used **ACA private nano** (Foundry `gpt-5-nano`) with manual approval. In this build, **Branch** worked directly in `/workspace`. Choosing **Allow Once** ran `node anonymous-get.mjs` once. The deliberate failure expected HTTP 401, received 200 and exited with code 2.
4. The operator deleted the workstation's `host.key` and retained `sessions.json`. After **Disconnect**, **Developer: Reload Window** and **Connect to Host...**, the loopback port changed. Opening the previous conversation prompted for folder trust again. The session and chat IDs matched, and the restored chat contained the original prompt and tool output. The follow-up recalled all three numbers with zero tool calls.
5. The sandbox recorded four allowed Foundry Responses POSTs. The extension forgot the assignment and cleared the test sign-in preferences. Cleanup removed both disposable resource groups, local run directories, the temporary client app, its service principal, the user grant and the isolated Insiders installation and profile.

### Local token checks

**No plaintext local bridge token was observed in the monitored files.** File watchers and 1,563 scans covered the disposable user data, extensions and temporary directories through editor exit. Across 224 files there were no read or watcher errors, no temporary bridge profile, no `chat.remoteAgentHosts` entry and no matching `tkn` or `connectionToken` values. A second check for new 64-character hex strings found destination lookup hashes and session metadata hashes. A separate test passed an inert marker through the same registration API. Eleven scans, including one after exit, found no plaintext marker.

These checks cover the observed files on this build. They cannot exclude brief writes between reads, other directories, swap or crash dumps. The [local bridge token](architecture.md#can-vs-code-agents-keep-the-token-out-of-settings) is separate from the server's `host.key`, which the operator intentionally writes for import.

### Repeatable desktop and offline checks

The [desktop smoke test](../extensions/vscode/test/smoke-insiders.cjs) installed the VSIX in a disposable profile, enabled the proposal for `zetomatoz.remote-ahp-insiders` and used the real Agents window. Two Connect and Disconnect cycles reached a local mock host. Both sent an AHP `initialize` from `vscode-agents-window`, neither forwarded the local token, both sockets closed and `chat.remoteAgentHosts` remained empty. The mock did not provide a model or a full session.

After building both packages, run the following optional check on a Mac with Insiders installed. Set `REMOTE_AHP_INSIDERS_APP` to the absolute path of the Insiders `.app` if it is outside `/Applications`. The test opens a separate window and removes its own profile.

```sh
npm --prefix extensions/vscode run test:insiders
```

The offline tests exercise both packaged editions with simulated VS Code authentication and real loopback sockets. They check fresh local tokens, saved key reuse after deleting `host.key`, sign-out and rejection of changed assignments. They also check that Insiders refuses missing API access, handles disconnect during sign-in and closes the listener after a rejected registration without creating a profile.

## In-memory host registration

On December 22, 2026 (UTC), a temporary test extension ran inside the **VS Code desktop 1.151.1 Agents window on macOS**. It used fresh user data and extension directories, the compiled [Remote AHP core](../packages/remote-ahp/src/index.ts) and a mock Agent Host on loopback. The test used no Azure resources, Microsoft sign-in or real host keys. The [shipped profile flow](architecture.md#where-the-local-token-is-exposed) remains unchanged.

| Check | Observation |
| --- | --- |
| API access | Calling `vscode.chat.registerRemoteAgentHost` without proposed API access failed. Declaring `remoteAgentHost` in the test manifest alone also failed. Enabling the proposal for that test extension explicitly succeeded. |
| Actual client | The Agents window supplied the expected synthetic `tkn` to a local test listener and sent an AHP `initialize` identifying itself as `vscode-agents-window`. |
| Bridge restart | The test registered the bridge, received `initialize` at the mock host, disposed the registration and closed the bridge. It repeated this with a new bridge and a different token. The mock received neither the local query token nor an authorization header on either connection. |
| Handshake failure | A separate mock returned HTTP 503. Agents made three attempts with the same synthetic token during the observation period. A retry can reuse the token. |
| Profile | `chat.remoteAgentHosts` remained empty. Checks of the isolated profile files found neither bridge token in plaintext while running or after disposal. The separate synthetic-marker tests also found no marker in the profiles after exit or in captured process output. |

To repeat the experiment with a local mock host, use an [isolated extension test](https://code.visualstudio.com/api/working-with-extensions/testing-extension).

1. Launch with `--agents` and fresh `--user-data-dir` and `--extensions-dir` directories. Enable remote hosts and automatic connection. Keep `chat.remoteAgentHosts` empty.
2. Set `capabilities.agentsWindow.supported` to `true` and declare `enabledApiProposals: ["remoteAgentHost"]` in the test extension. Compare normal launch with [development opt-in](https://code.visualstudio.com/api/advanced-topics/using-proposed-api) via `--enable-proposed-api=<test-extension-id>` scoped to the disposable test.
3. Call `connect()` with a direct loopback mock. From the returned local URL, pass the host and port as `address` and the `tkn` value as `connectionToken` to the [registration API](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.remoteAgentHost.d.ts). Check the client identity in `initialize` at the mock. Dispose, close and repeat.
4. Check only the disposable profile for the test value while connected and after disposal. Use an inert marker for post-exit and error checks. Record only pass or fail for token comparisons.

These checks cover local authentication and the first AHP message. They do not establish that a full session resumes after changing addresses, that the separate profile can access the original Microsoft session and Secret Storage, or that the OS never writes process memory to swap or crash dumps. The [architecture guide](architecture.md#choosing-a-mitigation) distinguishes avoiding a token file from isolating applications.

## Live private ACA and Foundry demo

Earlier private trials on December 20 used a temporary ACI management relay. Two runs each recorded two allowed inference POSTs. [Foundry request records](../infra/attribution.kql) matched all four successful calls to the sandbox identity. A previous extension trial also exercised manual tool approval. These historical results apply to that deployment and relay. The [current private demo](../demos/vscode-aca/private-networking/) requires direct routing and separate validation on the intended workstation.

## Running checks from this checkout

Use Node 24, npm and Bash on macOS or Linux. From the repository root

```sh
bash scripts/install.sh
bash scripts/check.sh
```

After dependency installation, this needs no Azure account, remote host or model. It tests the clients, provisioning library, demo operator, coverage reporter, shell syntax and intentional HTTP failure. It packs the CLI and provisioning library separately, builds both VSIX files and runs [bundle tests](../extensions/vscode/test-vsix.cjs) on the extracted entry points. `REMOTE_AHP_EXTENSION` and `REMOTE_AHP_INSIDERS_EXTENSION` select the corresponding extracted `extension/` directories for individual editor tests. Run `npm --prefix extensions/vscode run test:vsix` to verify the packages in `dist/` again.

The [release verifier](../extensions/vscode/verify-release.cjs) checks the extension ID, version, commands, settings, proposed API declaration, entry point, separate ACA module and bootstrap files. The Marketplace check rejects an Insiders bundle. The Insiders check requires exactly `remoteAgentHost` and rejects the profile writer. Both checks run on every platform in [Desktop clients](../.github/workflows/clients.yml). The real desktop test is separate.

| Suite | What it checks |
| --- | --- |
| [Core and CLI](../packages/remote-ahp/test/) | Auth modes, private DNS pinning, public routing, exact forwarding, bounded messages, endpoint delivery, contributor lifetime, cancellation and shutdown |
| [VS Code](../extensions/vscode/test/) | Selected account, tenant and app hints, sign-out, storage consent, import, changed assignments, file removal, reactivation and forget |
| [SDK provisioning](../packages/aca-provisioning/test/workspace.test.ts) | SDK serialization with a simulated HTTP transport, file staging, port policy, egress, DNS, cancellation and rollback |
| [Operator](../demos/vscode-aca/test/demo.test.ts) | Simulated Azure CLI and sandbox operations, private links, restricted files, interrupted setup, concurrency and guarded recovery |
| [Assignment contract](../tests/assignment.test.mts) | The actual bridge resolver reads the operator's public and private session maps before and after local key deletion |
| [HTTP fixture](../tests/demo-fixture.sh) | Loopback server, missing authorization, expected 401, actual 200 and exit 2 |

## Coverage

After dependency installation, run Node's built-in test coverage on compiled modules. The reports exclude bundled third-party code.

```sh
bash scripts/coverage.sh
```

The [workflow](../.github/workflows/clients.yml) reports three independent checks. The combined result weights measured lines by count. Tests and the deliberate failure fixture are excluded.

| Scope | Minimum |
| --- | --- |
| Production TypeScript compiled to JS | 95% lines and 90% branches |
| Provisioning library and demo operator | 85% lines |
| Overall | 90% combined lines |

Coverage reports go under `tests/results/coverage/`. Inspect `production.lcov`, `demo.lcov` and `demo/index.html` there. The [TypeScript reporter](../scripts/coverage-report.mts) fails if an expected module is absent. Coverage is separate from the four platform test jobs and from live Azure validation.

## Standalone Agent Host

This optional integration check starts a local VS Code Agent Host and connects through the CLI with a random host key and no Azure credentials. The VS Code CLI may download its matching server. Use its executable path.

```sh
export REMOTE_AHP_AGENT_HOST="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code-tunnel"
npm --prefix packages/remote-ahp run test:standalone
```

To check a packed install, set `REMOTE_AHP_CLI` to the absolute installed `@remote-ahp/core/dist/cli.js`. On macOS the installed tarball negotiated AHP 1.2.0, completed ping and listed three agents. No model turn is required for this test. Host startup output can contain its key and must remain private.
