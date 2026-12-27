# Maintaining Remote AHP

Keep the TypeScript libraries editor-independent. The CLI and VS Code extension share `@remote-ahp/core` for transport, destination checks and teardown. They supply their own credential callbacks. Both VSIX files include an on-demand [Sandboxes](../extensions/vscode/src/sandboxes.ts) registry. Compose [provider contracts](../packages/sandboxes/) with the bundled Azure adapters. Keep `@remote-ahp/sandboxes`, `@remote-ahp/aca-provisioning` and the Azure Sandboxes SDK out of the CLI, bridge and editor activation bundles. Only an explicit sandbox management operation may load the provider. The demo owns disposable group creation, role grants, model deployment, the terminal and local handoff files.

## Choose the relevant project skill

- [Core and CLI](skills/remote-ahp-core/SKILL.md) covers map validation, private DNS, WSS, cancellation and registration.
- [VS Code](skills/remote-ahp-vscode/SKILL.md) covers sign-in, credential storage, reconnect and the Marketplace and Insiders VSIX files.
- [ACA provisioning and demo](skills/remote-ahp-aca/SKILL.md) covers the provider interfaces, Azure SDK, gateway, group ownership, policy verification and recovery.

## Invariants

- Preserve `connect NAME` and the Azure-free `connect URL`. Keep direct, explicitly public ACA and private ACA destinations distinct. Never fall back to a different identity or route after failure.
- Both VS Code editions default to Microsoft sign-in. Only explicit selection may invoke Azure CLI for ACA. Preserve the original provider on sandbox reconnect and deletion. Check the CLI user, tenant and subscription, keep token audiences fixed and reject changes without trying another credential.
- Keep host tokens, private endpoints, access tokens, profile contents and raw upstream errors out of logs. Never put credentials in settings, process arguments, exception text or test snapshots.
- Keep the existing disposable loopback token file confined to the Marketplace and default CLI launchers. Only Insiders may use the `remoteAgentHost` proposal. It must stop on failure without writing a profile. Keep the Marketplace and Insiders packages, release tags and upload jobs separate.
- Keep manual approvals and bounded forwarding. Exercise disconnect while authentication is pending. Never replay a remote command on reconnect.
- Keep the management identity, developer ingress identity and inference identity separate. Save a recovery checkpoint before creating a sandbox and again after learning its ID. Deliver the key through `saveKey` only after verifying the restricted port.
- In Sandboxes, require an approved plan before creation and separate confirmation before deletion. Check ownership before removal and preserve recovery state until absence is verified. Use VS Code Secret Storage directly. Never write a workstation host key file during self-service setup.
- Default new sandboxes to Managed Mode. Offer Direct once only for an unset mode with no gateway configuration and Direct allowed. Require a positive user choice. Respect an explicit Direct preference only when allowed. Never downgrade after cancellation, partial configuration, a denial or a provider failure. Resolve existing workspaces through the original saved provider regardless of creation defaults.
- Managed Mode uses operator policy, delegated consent and temporary Git egress grants. Keep developer Git credentials in the credential provider. No Git traffic crosses the workstation. Close checkout access before Agent Host starts. Keep the existing /enterprise API, issued labels, saved provider aliases and settings compatible.
- In Direct Mode keep developer Azure Repos credentials on the workstation. Require a repository and account confirmation before metadata and a separate billable approval before checkout. Reconnect and deletion must not touch Git. Exercise both editions with the local private repository fixture.
- In Direct Mode keep [project configuration](../docs/workspace-profiles.md) in the provisioning library. Read `remote-ahp.yaml` only on explicit creation. Use native ACA manifests, automatic container discovery and one reviewed local snapshot or pinned Git checkout. No project controls the management endpoint, account, group, identity or private ingress. Derive the region from the verified existing group and preserve it for deletion.

## Documentation

Write each Markdown paragraph or list item on one source line and let the reader's editor wrap it. Preserve meaningful line breaks in tables, code and diagrams. Explain the AHP client contract first and label examples that depend on a particular client, version or deployment.

## Validation

Use Node 24 for development. Run `bash scripts/install.sh` for the locked installs, `bash scripts/check.sh` for offline checks and packaging, and `bash scripts/coverage.sh` for the separate coverage gates. Write a regression test for behavior changes. For the optional standalone host, set `REMOTE_AHP_AGENT_HOST` to the absolute path of the VS Code `code-tunnel` executable and run `npm --prefix packages/remote-ahp run test:standalone`. The [live demo](../demos/vscode-aca/) requires separate authorization. Keep release uploads separate from local installs.

Test both packaged entry points with `npm --prefix extensions/vscode run test:vsix` after packaging. The [optional macOS Insiders test](../extensions/vscode/docs/insiders.md#macos-desktop-test) uses a fresh profile and a loopback mock. It needs no sign-in or Azure deployment.
