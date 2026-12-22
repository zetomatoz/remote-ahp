# Remote AHP roadmap

## What works today

The [VS Code extension](../extensions/vscode/) and [standalone CLI](../packages/remote-ahp/) share one TypeScript bridge. Public ACA sign-in, key import and reconnect were [verified with Copilot CLI](validation.md#public-endpoints). Both VS Code editions now include [Sandboxes](../extensions/vscode/docs/setup.md#sandboxes). The first provider shares the [ACA provisioning library](../packages/aca-provisioning/) with the TypeScript demo operator.

The [Insiders VSIX](validation.md#insiders-vsix) used VS Code Microsoft sign-in and resumed the same live ACA chat after a bridge port change. The host key came from Secret Storage. VS Code asked for folder trust again.

The 0.7.0 builds add [Azure CLI sign-in](../extensions/vscode/docs/setup.md#azure-cli) for both editions. [Read-only Azure checks and package tests](validation.md#azure-cli-authentication-in-070) cover separate parts of the workflow.

## Next validation milestones

Track stabilization of [remoteAgentHost](https://github.com/microsoft/vscode/pull/348728) before moving in-memory registration to the Marketplace edition.

1. Verify the [Sandboxes command](validation.md#azure-cli-authentication-in-070) in both packaged editions against a live approved group. Check creation, model registration, reconnect, cancellation and removal without a key file. Correlate the [Foundry request records](../infra/attribution.kql) with the sandbox identity. Record setup time and cost.
2. Repeat on a [managed Windows workstation](platforms.md#windows-vdi) with private DNS and direct TCP 443 access. Test the tenant's broker flow, sign-out, token expiry and host key rotation. Verify private Foundry access and revocation during a long-running session.
3. Exercise [managed identity](connect.md#direct-managed-identity-on-an-azure-vm) from an approved Azure VM. Verify correct principal selection and rejection of incorrect credentials without logging request targets.
4. Implement the [managed assignment proposal](aca-workspace-design.md). Keep creation rights with the operator. Support delivery to another developer, rotation, expiry and cleanup without exposing a key in chat.
5. Test a second AHP client and an independently implemented WSS host. Keep the CLI pipe and endpoint file compatible. Evaluate an ACP adapter separately for IDEs that require protocol translation.

[Overview](../README.md) · [Architecture](architecture.md) · [Test evidence](validation.md)
