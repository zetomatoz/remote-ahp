# Remote AHP demos

Both variants prepare a disposable Linux sandbox with Agent Host, Copilot CLI and an intentional [HTTP test failure](shared/fixture/anonymous-get.mjs). Connect with the standard [VS Code extension](../extensions/vscode/). The launcher never opens a second bridge.

| Demo | Operator creates | Connection |
| --- | --- | --- |
| [Public ACA](vscode-aca/) | Temporary group, sandbox group, identity, Foundry deployment and sandbox | Public East US 2 ingress protected by Entra and a host key |
| [Private ACA](vscode-aca/private-networking/) | One labelled sandbox in an existing test foundation | Private DNS, routed TCP 443, Entra and a host key |

The [operator](vscode-aca/src/demo.ts) manages prompts, local state and cleanup. [Azure resources](vscode-aca/src/foundation.ts) and [workspace preparation](../packages/aca-provisioning/) have separate ownership rules. Disposable public groups require a matching tag and expected inventory. Private runs leave the foundation in place.

After `bash scripts/install.sh` run `npm --prefix packages/aca-provisioning test`, `npm --prefix demos/vscode-aca test` and `bash tests/demo-fixture.sh` from the repository root to test without Azure. Live runs incur cost. Use the cleanup command from the checkout that created the run. See [validation](../docs/validation.md) for the exact scope of the live test.
