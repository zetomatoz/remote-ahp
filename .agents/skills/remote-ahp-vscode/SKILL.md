---
name: remote-ahp-vscode
description: Maintain Remote AHP VS Code commands, Microsoft authentication, saved workspace credentials and separate Marketplace and Insiders VSIX builds. Use for sign-in, reconnect and editor lifecycle changes.
---

# VS Code integration

Trace `extensions/vscode/src/client.ts`, `authentication.ts` and `importWorkspace.ts`. Keep common connection logic there. Use `extension.ts` for the Marketplace entry point and `insiders.ts` for Insiders. Keep editor integration in the adapter. The integrated ACA path uses the Microsoft provider. A cancelled session must stop the attempt without trying another identity provider.

- Select the tenant and public client only from explicit user choices. Use the fixed ACA resource. Request a current token for the chosen account at each WSS upgrade. Test account change and sign-out.
- Resolve and verify the assignment before reading a credential. Save only with consent. Verify changed destinations cannot reuse a saved secret and forgetting still works after the map disappears.
- For reconnect, remove the disposable source key after import, disconnect, reload and reconnect. Verify a real upstream exchange. A listening local socket alone proves very little.
- Run `npm --prefix extensions/vscode test` after installing the core, provisioning and extension lockfiles. Build with `npm --prefix extensions/vscode run package` and run `npm --prefix extensions/vscode run test:vsix`. Check the packaged bundles, not just the source entry points.

## Edition boundaries

- Keep `zetomatoz.remote-ahp` and its `remoteAhp` commands and settings compatible. Only this extension uses the generated temporary profile and launches another Agents window. Exclude all proposed APIs from the Marketplace manifest and bundle.
- Scope `remoteAgentHost` to `zetomatoz.remote-ahp-insiders`. Use separate `remoteAhpInsiders` commands and settings. Check the Insiders Agents window and manual approvals before Connect. Pass only the validated loopback address and separate local token to the registration API. Never persist the registration, launch a second window or fall back to a file. Dispose on cancellation, disconnect, sign-out and deactivation.
- Exercise denial, missing API, failed registration, changed assignments and late sign-in. Assert no new profile, no listener after failure and a fresh token on reconnect. Test both extracted bundles with simulated authentication. On macOS, use the [isolated desktop test](../../../docs/validation.md#insiders-vsix) for actual Insiders API compatibility.
- Keep the Marketplace workflow restricted to the exact stable artifact and `vscode-vX.Y.Z` tags. Use the separate `remote-ahp-vscode-insiders` artifact and `vscode-insiders-vX.Y.Z` GitHub prerelease workflow for Insiders. Verify each archive with `verify-release.cjs`. Never add flags that bypass proposal checks. Report local, hosted, live Azure and release results separately.

## Provisioning boundary

Both editions consume prepared assignments and ship the Sandboxes command. Trace `src/sandboxes.ts` into the on-demand `src/sandboxes/aca.ts` adapter. Register future providers with stable IDs and lazy loaders. Keep the SDK outside the activation bundles, core and CLI. Check the separate provider bundle and all five packaged bootstrap assets with the release verifier. Keep demo code out of the VSIX. The reusable package accepts an explicit TokenCredential, group and plan. Bind the verified entry delivered to `saveKey` to the same resolved destination used by import. Use Secret Storage and a separate recovery journal for `checkpoint`. A failed sign-in or cancelled setup must never switch identities, run a demo command or create resources during Connect.

Use `test/sandboxes.test.cjs` for setup, consent, public and private routing, key handoff, reconnect, cancellation and cleanup after failure. Reconnect must use the original account and ingress scope alone. Forget must preserve removal metadata. Deletion requires confirmation and verified ownership.

For a full checkout run `bash scripts/install.sh`. Exercise the import and forget flow with a generated single-entry map, a missing source key and a changed sandbox ID. Check the [design note](../../../docs/aca-workspace-design.md) for the distinction between available features and proposed setup commands.
