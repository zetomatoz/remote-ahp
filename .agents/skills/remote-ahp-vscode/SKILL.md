---
name: remote-ahp-vscode
description: Maintain Remote AHP VS Code commands, Microsoft and Azure CLI authentication, saved workspace credentials and separate Marketplace and Insiders VSIX builds. Use for sign-in, reconnect and editor lifecycle changes.
---

# VS Code integration

Trace `extensions/vscode/src/client.ts`, `authentication.ts`, `azureCli.ts` and `importWorkspace.ts`. Keep common connection logic there. Use `extension.ts` for the Marketplace entry point and `insiders.ts` for Insiders. Keep editor integration in the adapter. The integrated ACA path defaults to the Microsoft provider. Both editions can use Azure CLI by explicit user choice. A cancelled or failed session must stop the attempt without trying another provider.

- For Direct Mode Azure Repos confirm the URL and selected identity before reading private metadata. Request only the fixed Azure DevOps audience for this step and the approved transfer. Recheck the same identity on both calls. Test both sign-in providers in each extracted VSIX with the local fixture. Reject changed accounts or lost consent. No Git token belongs in global state, Secret Storage, sandbox settings or reconnect.
- Select the tenant and public client only from explicit user choices. Use the fixed ACA resource. Request a current token for the chosen account at each WSS upgrade. Test account change and sign-out.
- Exercise **Use Azure CLI for ACA** and the one-sandbox picker in both editions. Verify ingress before saving the profile preference. Preserve legacy Microsoft records and keep the provider and verified identity with each sandbox and recovery checkpoint. Resetting preferences must leave existing workspaces intact.
- Keep `az` execution in the local extension host, outside the workspace. Use the process helper with fixed arguments, timeout, bounded output and cancellation. Allow only the approved resources. Never run login or account selection, accept a user-supplied command, reuse another application’s ID, expose CLI output or invoke a default credential chain. Validate the active Azure public cloud user, tenant and subscription before and after token issuance, plus the returned token metadata.
- Test account changes during issuance, sign-out on the next request, invalid expiry, cancellation, rollback and cleanup retry. Azure CLI has no VS Code sign-out event. Keep existing sockets and revocation limitations explicit. In the offline suite mock the process boundary so a developer’s real CLI is never used.
- Resolve and verify the assignment before reading a credential. Save only with consent. Verify changed destinations cannot reuse a saved secret and forgetting still works after the map disappears.
- For reconnect, remove the disposable source key after import, disconnect, reload and reconnect. Verify a real upstream exchange. A listening local socket alone proves very little.
- Run `npm --prefix extensions/vscode test` after installing the core, provisioning and extension lockfiles. Build with `npm --prefix extensions/vscode run package` and run `npm --prefix extensions/vscode run test:vsix`. Check the packaged bundles, not just the source entry points.

## Edition boundaries

- Keep `zetomatoz.remote-ahp` and its `remoteAhp` commands and settings compatible. Only this extension uses the generated temporary profile and launches another Agents window. Exclude all proposed APIs from the Marketplace manifest and bundle.
- Scope `remoteAgentHost` to `zetomatoz.remote-ahp-insiders`. Use separate `remoteAhpInsiders` commands and settings. Check the Insiders Agents window and manual approvals before Connect. Pass only the validated loopback address and separate local token to the registration API. Never persist the registration, launch a second window or fall back to a file. Dispose on cancellation, disconnect, detected sign-in loss and deactivation.
- Exercise denial, missing API, failed registration, changed assignments and late sign-in. Assert no new profile, no listener after failure and a fresh token on reconnect. Test both extracted bundles with simulated authentication. On macOS, use the [isolated desktop test](../../../extensions/vscode/docs/insiders.md#macos-desktop-test) for actual Insiders API compatibility.
- Keep the Marketplace workflow restricted to the exact stable artifact and `vscode-vX.Y.Z` tags. Use the separate `remote-ahp-vscode-insiders` artifact and `vscode-insiders-vX.Y.Z` GitHub prerelease workflow for Insiders. Verify each archive with `verify-release.cjs`. Never add flags that bypass proposal checks. Report local, hosted, live Azure and release results separately.

## Enterprise Mode

- Follow the [developer guide](../../../extensions/vscode/docs/sandboxes.md#enterprise-mode) and `src/sandboxes/enterprise.ts`. Keep Direct Mode as the default. Read only user-level machine settings for mode, endpoint, tenant and application ID. Never derive a token audience from a project, map or recovery record. Verify the original gateway before reusing a record.
- Both editions must request `Sandbox.Use` for the chosen public client, keep ACA ingress separate and use the same developer for browser consent. Reject untrusted login URLs, wrong accounts and unverified approvals. Never log the redirect, one-time code, key, verifier or bearer. Only the host key goes into Secret Storage.
- Run `test/enterprise.test.cjs` in the source and extracted package suites. Exercise both sign-in methods, initial checkout, explicit read and push windows, revoke while connected, recovery, forgetting and cleanup. Reconnect without Git authorization. Verify no proposed API in stable, no local-token profile in Insiders and no ACA SDK or Git relay in the Enterprise bundle.

## Provisioning boundary

Both editions consume prepared assignments and ship the Sandboxes command. In Direct Mode trace `src/sandboxes.ts` into the on-demand `src/sandboxes/aca.ts` adapter. Register future providers with stable IDs and lazy loaders. Keep the SDK outside the activation bundles, core and CLI. Check the separate provider bundle and the compiled sandbox listener and packaged bootstrap assets with the release verifier. Keep demo code out of the VSIX. The reusable package accepts an explicit TokenCredential, group and plan. Bind the verified entry delivered to `saveKey` to the same resolved destination used by import. Use Secret Storage and a separate recovery journal for `checkpoint`. A failed sign-in or cancelled setup must never switch identities, run a demo command or create resources during Connect.

Use user-scoped machine defaults only. Test **Create from File...** with [remote-ahp.yaml](../../../demos/dotnet/remote-ahp.yaml), older JSON profiles and direct container files. Exercise **Create from Folder...** and **Create from Git...** in both extracted VSIXs. Keep project selection explicit and the YAML parser in the lazy provider. Review region, source commit or upload list, image, size, lifetime, setup command, outbound rules, identities and commit attribution. Never read the ambient workspace or rerun discovery on Connect. Persist the model and original identity with the assignment and the region with recovery. Keep the secret separate. Verify that disconnect and reconnect do not reread the project or request another host key.

Use `test/sandboxes.test.cjs` for setup, consent, public and private routing, key handoff, reconnect, cancellation and cleanup after failure. Reconnect must use the original account and ingress scope alone. Forget must preserve removal metadata. Deletion requires confirmation and verified ownership.

For a full checkout run `bash scripts/install.sh`. Exercise the import and forget flow with a generated single-entry map, a missing source key and a changed sandbox ID. Check the [design note](../../../docs/sandboxes.md) for the distinction between available features and proposed setup commands.
