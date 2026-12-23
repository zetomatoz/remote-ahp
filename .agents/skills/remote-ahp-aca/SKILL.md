---
name: remote-ahp-aca
description: Maintain the reusable TypeScript ACA workspace provisioning library, Azure Sandboxes SDK adapter, demo operator, protected ports, egress, cleanup and recovery. Use for SDK upgrades, bootstrap changes, management integration or ACA validation.
---

# ACA provisioning and demo

Read `packages/aca-provisioning/README.md` for the public contract. Follow `src/index.ts`, `src/policy.ts`, `src/workspace.ts` and the packaged `assets/` in that library. Read `demos/vscode-aca/README.md` and `demos/vscode-aca/src/demo.ts` for the current operator.

## Ownership

- Keep the package independent of VS Code, Azure CLI, local credentials, terminal prompts and the demo fixture. Use the caller's explicit TokenCredential for one approved East US 2 group. Check the pinned SDK declarations before following examples. The 2.x data-plane package uses `sandboxes.create` with explicit polling.
- Keep disposable resource groups, role assignments, Foundry deployment, private foundation checks and infrastructure CLI commands in the demo. The operator uses a subscription-bound AzureCliCredential. The Sandboxes adapter in `extensions/vscode/src/sandboxes/aca.ts` requests the SDK management scope for the selected user through VS Code Microsoft sign-in or explicitly chosen Azure CLI. It reads the group via Azure Resource Manager and identifies the tenant-local user through Graph. Check each audience independently and reject account or route changes. Use the extension’s fixed Azure CLI helper only for account and token queries. Bind CLI creation to the active subscription and record the same provider for deletion. Reject mismatches and verify recovery after cancellation. Keep ingress authentication and the sandbox inference identity independent.
- Create with no exposed ports and deny-by-default egress. Limit download hosts during setup. Close bootstrap egress before running Git, NuGet or postCreateCommand. Check all effective egress transforms and identities. Keep the bootstrap free of project commands. Verify private DNS inside the developer container when using private Foundry. Check the exact regional hostname, tenant and object ID on the effective port and reject extra access.
- Test the default azure-dev disk with the pinned base image and the image-based .NET profile in demos/dotnet. Use the [profile guide](../../../docs/workspace-profiles.md) and update the schema and validator together. Keep disk imports separate from sandbox creation. Separate caller attribution, Entra port access and workload permissions. Use identity or group secret references in the egress policy only. Check both read and push paths and keep download redirects free of credentials.
- Send only a SHA-256 verifier to the VM. Keep the listener outside Docker and use a separate internal token through stdin. Never record a token-bearing CLI banner. Test a wrong key, correct key and reconnect.
- Keep the key out of returned assignments, checkpoints, process arguments, diagnostics and logs. Test the saveKey callback. The demo removes its local key after import. The extension delivers the key directly to Secret Storage without any local handoff files. Keep manual approvals and never replay a remote turn.
- Save the unused label before create and record the ID immediately afterwards. Preserve recovery metadata when cleanup fails. Verify subscription, ownership tag, inventory and remaining sandboxes before deleting a public group. On private runs delete only the matching labelled sandbox. Keep rollback independent of the cancelled setup signal. Notify the editor via `rolledBack` only after verifying absence. The extension manages a single labelled sandbox in an existing group and must never delete the group.

## Validation

Use Node 24 and `bash scripts/install.sh`. Run `npm --prefix packages/aca-provisioning test`, `npm --prefix demos/vscode-aca test` and `bash tests/demo-fixture.sh`. Exercise SDK serialization through the fake HTTP transport, partial setup, interruption, mismatched ownership and retry. The intentional fixture expects 401, receives 200 and exits 2. Run `bash scripts/check.sh` and `bash scripts/coverage.sh` before handoff.

Record the exact extension edition, editor build and profile. Marketplace uses a separate Agents profile. Insiders registers in the same window and needs its own import and sign-in preferences. Record whether the extension used VS Code Microsoft sign-in or Azure CLI. Never inspect a live token or copy it between editions. A loopback Insiders test cannot establish live ACA access.

A read-only [preflight](../../../extensions/vscode/docs/sandboxes.md) ends at the billable confirmation. Distinguish token acquisition and successful Graph and Azure Resource Manager reads from permission to create, connect and delete. Treat live runs as a separate billable action. Follow the demo guide for a specifically authorized public or private run. Report ingress, key reuse, remote command and follow-up evidence separately. Forget the demo assignment, use the matching cleanup command and verify removal. Retain recovery state if removal is unconfirmed.

The [scripted .NET demo](../../../demos/dotnet/) uses an existing approved public group and creates just one labelled sandbox. Its local commit disappears at deletion. The optional --prompt mode is a real billable Copilot CLI turn. Verify the exact response, the Foundry POST and chat history after reconnect. Never automatically approve a tool request. Verify removal and preserve the recovery journal if cleanup fails.

Use folder isolation for the Node fixture. In Insiders 1.152 the equivalent was Branch. The sandbox user cannot create `/workspace.worktrees`. Check the session and chat IDs plus the original tool output on reconnect. Restoring history can change the turn ID. Verify zero new tool calls on the follow-up.

For Azure CLI management, check the subscription and tenant around the Graph user lookup. The lookup rejects `--subscription`. Select only the subscription for `AzureCliCredential` because the CLI rejects simultaneous subscription and tenant selectors. Retain the tenant and object ID checks on the protected port.
