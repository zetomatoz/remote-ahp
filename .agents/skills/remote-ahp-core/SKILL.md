---
name: remote-ahp-core
description: Refactor or test the Remote AHP TypeScript library, CLI and WebSocket transport. Use for destination parsing, protocol forwarding, contributor registration, cancellation or package changes.
---

# Remote AHP core

Start in `packages/remote-ahp/src`. Follow one connection from `target.ts` through `index.ts` and `transport.ts`. Keep VS Code out of the library. Within this package only the standalone CLI adapter loads Azure Identity. The VS Code adapter supplies its own explicit Microsoft or Azure CLI credential callbacks. Keep CLI subprocesses, provider selection, account state and the provisioning SDK out of the transport library. A direct URL works without an Azure identity or map.

- Exercise both sides of a loopback relay. Preserve unknown JSON-RPC fields and whitespace. Bound payloads and pending writes. Reject bad local paths before connecting upstream.
- Keep private DNS validation and IP pinning together. Keep the original TLS hostname. Public ACA requires explicit `network: public` and exactly one port label under `<region>.adcproxy.io`. Exercise East US 2, West Europe and malformed suffixes. The provisioning adapter checks the actual region against the group. The bridge consumes only a verified assignment. Keep Git, YAML, SDK and folder discovery out of the connection path. A private Azure Repos checkout ends before Agent Host startup. Reconnect must work without repository access.
- Compare the complete model definition before rejoining a draining Foundry registration. Exercise the default and custom deployment with different limits. Test a different account or model under the same source ID and a disconnect while a provider hangs. Keep the demo's explicit prompt logic outside the bridge.
- Verify a fresh ingress callback on every new upstream WebSocket. Test cancellation during a pending token request, no replay, no provider fallback and no credential lookup for direct unauthenticated URLs.
- Use fixed events for diagnostics. Verify a synthetic secret and endpoint never reach stderr, settings or thrown messages. Use `localEndpoint` to validate loopback URLs. Only the Marketplace and default CLI launchers may put the disposable loopback credential in a generated profile. Insiders receives the address and token separately in memory. Keep the profile writer removable from its bundle.
- Run `npm --prefix packages/remote-ahp test`. Rebuild and exercise both VSIX files whenever changing the core API. Verify that the Insiders bundle excludes the profile writer and stable excludes experimental registration. Check the packed CLI in a clean directory when changing distribution.

## Assignment contract

The [Managed Mode](../../../docs/enterprise.md) Azure adapter and Direct Mode share the same assignment validator. Default mode selection belongs to the editor. The provider contracts and lifecycle live in [@remote-ahp/sandboxes](../../../packages/sandboxes/), separate from connection and reconnect. A direct WebSocket URL is independent of Direct Mode. Keep APIM, Credential Manager, Git authorization and the Azure management SDK out of the bridge. A Managed reconnect must only use the saved assignment, host key and current ACA ingress token. Exercise an actual WebSocket upgrade without any provisioning call, Git grant or new credential prompt.

The independent `packages/aca-provisioning` package produces an ACA entry and delivers its key separately. Keep management SDKs, operator commands and key creation out of the bridge. When changing the session shape, check both `src/target.ts` in the core and `src/assignment.ts` in provisioning. Exercise both routes through both file import and inline sandbox assignments. Reuse the same strict session validation. Reject mixed destinations and never load the provisioning SDK to connect. Use `bash scripts/install.sh`, `bash scripts/check.sh` and `bash scripts/coverage.sh` for the full Node 24 checks.
