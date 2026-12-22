# From an ACA sandbox to a connected Agent Host

**Status as of 0.7.0.** [Sandboxes](../extensions/vscode/docs/setup.md#sandboxes) supports self-service setup and removal in an existing Azure Container Apps group. The editor flow has [offline coverage](validation.md#azure-cli-authentication-in-070). Live trials so far used the [demo operator](../demos/vscode-aca/run). Managed handoff to another developer, rotation, revocation and resume remain proposals.

## Current boundary

The [TypeScript library](../packages/aca-provisioning/) creates an Agent Host in an existing group, verifies port access and delivers the key via a callback. The [demo operator](../demos/vscode-aca/src/demo.ts) owns Azure resource setup, the local session map and the temporary key file. The [import command](../extensions/vscode/src/importWorkspace.ts) confirms the sandbox ID, saves the key and retains a reference to the map. The [shared resolver](../packages/remote-ahp/src/target.ts) accepts both private and explicitly public assignments. The [live result](validation.md#public-endpoints) confirms that reconnect works after deleting the adjacent key file.

The next step is managed delivery to a different developer without giving them setup rights. Start with a trusted operator service or a separately invocable setup tool. Keep elevated operations out of the client connection path.

## Experience in VS Code

1. **Sandboxes...** lists built-in providers and local ownership records. The first provider creates a new sandbox for the signed-in user in an existing East US 2 group.
2. The ACA adapter reads the group and the user's tenant-local object ID. It shows the billable plan, network exposure, workspace location, bootstrap downloads, developer identity, model access and lifetime. Public exposure requires explicit confirmation.
3. The extension reports provisioning progress and offers **Connect** after saving the verified assignment. The first WSS connection still needs to succeed.
4. **Connect to Host...** works independently. Developers with a prepared assignment need no permission to create resources, change ingress or run management commands.
5. **Disconnect** ends the local bridge. **Delete Sandbox...** requires separate approval. An interrupted operation leaves a record for cleanup in the original profile.

Start with an existing group and an approved, empty sandbox configuration. Creating a group, VNet, Private Endpoint, DNS zone or model deployment remains a platform operation. An already configured Agent Host belongs in Connect. Refuse to overwrite an unknown server, occupied port or workspace.

## Ownership and reuse

```mermaid
flowchart TB
    ext["VS Code extension<br/>Commands, progress, SecretStorage"]
    ops["Operator or automation"]
    setup["ACA provisioning library<br/>Create, verify and remove"]
    cli["Embedded TypeScript bridge<br/>Connect by name"]
    client["VS Code Agents or another AHP client"]
    port["ACA ingress<br/>Entra port policy"]
    host["Sandbox<br/>Agent Host and workspace"]
    ext -.->|Sandboxes · ACA adapter| setup
    ops -->|Current demo operator| setup
    setup -->|Install host and key| host
    setup -->|Configure and read back policy| port
    ext -->|Host credential callback| cli
    client <-->|Loopback WebSocket| cli
    cli <-->|WSS with both credentials| port
    port <-->|Authorized upgrade| host
```

The [provider registry](../extensions/vscode/src/sandboxes.ts) loads the [ACA module](../extensions/vscode/src/sandboxes/aca.ts) for explicit setup or removal. It calls `createProvisioner(credential, group)` with a separately authorized SDK credential. Its `checkpoint` callback records the group, label and ID for recovery. Its `saveKey` callback uses the same destination-specific Secret Storage key as import. A separately deployed operator service remains an option where developers lack creation rights.

| Reuse from the provisioning package | Production behavior |
| --- | --- |
| [Workspace lifecycle](../packages/aca-provisioning/src/workspace.ts) | Create a fresh sandbox, record ownership, stage the host and install its credential. |
| [Host staging](../packages/aca-provisioning/assets/stage-host.sh) and [container setup](../packages/aca-provisioning/assets/setup.sh) | Verify archive digests, run as a non-root user and limit download access to setup. |
| [Server startup](../packages/aca-provisioning/assets/start.sh) | Add supervision and restart after resume. Remove the current container's one-hour sleep dependency for longer jobs. |
| [Port configuration](../packages/aca-provisioning/src/policy.ts) | Expose HTTP port 8080, disable anonymous access and verify the authorized tenant, object ID and returned hostname. |
| [Session publication](../demos/vscode-aca/src/state.ts) and [map validation](../packages/remote-ahp/src/target.ts) | Publish the validated destination separately from secrets. Keep the same map contract for both routes. |

Keep the failing test, disposable subscription resources, inference counters, and negative probes in the demos or test suite. Do not import demo sources into the shipped client.

## Host token lifecycle

The setup tool generates **one random 32-byte key per sandbox assignment** after validating the target and before starting the host. Encode it as hex to match [credential validation](../packages/remote-ahp/src/target.ts). Entra protects the port. The key authenticates the connection to the host. The bridge generates a third, local-only token for the editor.

### Self-service on one workstation

1. The key is bound to the verified sandbox ID, hostname and private IP when applicable. The connection and cleanup record keep the original provider, account and tenant, plus the public client choice for Microsoft sign-in or the subscription for Azure CLI. An alias alone cannot select a secret.
2. Install the same key in a restricted file outside the checkout on the execution host. Use owner-only permissions from creation. Remove temporary staging copies. Pass the file path to `--connection-token-file`. Treat host startup output as sensitive because it can contain the token.
3. Start with ingress closed. Verify local readiness, apply and read back the Entra policy, save the host key, then publish the alias. Check WSS and AHP initialization when the developer connects.
4. On reconnect, validate the saved target binding before reading the key. Pass it to the embedded bridge through its credential callback or to the standalone CLI on redirected stdin. The bridge obtains its own Entra bearer for each upgrade. The Marketplace edition writes only the temporary loopback credential to its generated profile. The [Insiders edition](architecture.md#can-vs-code-agents-keep-the-token-out-of-settings) registers that credential in memory.

No host keys in arguments, environment variables, settings, session maps, diagnostics or telemetry. Redact request targets and private URLs. Code running as the host user may read its key. Use separate sandboxes for different trust boundaries. A token file does not isolate same-user code.

### Operator prepares a workspace for someone else

Use an organization-managed secret store, initially an existing Azure Key Vault. The operator publishes a versioned secret and a trusted assignment containing the destination, developer, expiry and secret reference. Grant only the assigned developer access to that secret. Restrict vault destinations to approved configuration. The extension verifies the signed-in assignment, retrieves the key as that developer and pipes it to the bridge. Fetch on each connection so a stale local cache cannot silently override rotation.

The client needs access to the secret store as well as the ACA port. The operator needs a secure way to install the key and verify the policy, but does not need to be added to the developer's port allowlist. Never fall back to printing a key when delivery fails. Existing externally managed credential files remain supported through the existing connect flow.

### Rotation, loss and revocation

- **Rotate** by closing admission, terminating active host connections, staging a new key version, restarting the host and checking that the old key fails. Activate the new assignment and reopen access to the authorized developer. If interrupted, keep admission closed until reconciliation.
- **Lost workstation** means re-enroll and rotate a self-service key. Do not recover it from server logs. For managed assignments, revoke the old device's access and rotate before reissuing.
- **Revoke** by removing port access, stopping the host to end live sockets and withdrawing secret access. Never clear the last object ID while leaving a tenant-wide policy enabled. Verify denial before reporting completion. Remove local records when reachable. Expiry needs enforcement on the server or by a platform controller even while VS Code is closed.

## Connection contract

Keep `connect NAME` and `connect URL`. The named session format includes an explicit public variant alongside private entries. These examples show the shape only.

```json
{
  "fix": {
    "sandbox_id": "10000000-0000-4000-8000-000000000001",
    "host": "example.region.azurecontainerapps.io",
    "ip": "10.20.1.4"
  },
  "experiment": {
    "sandbox_id": "10000000-0000-4000-8000-000000000002",
    "host": "example.eastus2.adcproxy.io",
    "network": "public"
  }
}
```

- Private requires the approved private IPv4 address, matching DNS and TCP pinning with hostname TLS validation. A route to 443 is still required.
- Public requires an explicit marker and the exact port hostname returned by ACA for the approved region and sandbox. Reject arbitrary suffixes, redirects, mixed shapes, duplicate entries and missing private IPs. Validate the trusted assignment before credential acquisition. Never infer public access from a private failure or retry on another route.
- Both use WSS, an Entra bearer for `https://auth.adcproxy.io/.default` and the host's `tkn` query parameter. Direct URLs retain their independent auth modes and never initialize Azure Identity. Reject unsupported versions of an overridden bridge before sending credentials.

## Optional model and workspace hooks

A workspace is **connected** when the actual client negotiates AHP and can discover the host. **Ready for a model turn** additionally requires a usable agent and model. Report both states independently.

| Phase | Inputs and behavior | Result on failure |
| --- | --- | --- |
| Prepare workspace | Approved image, working directory and optional checkout reference. Verify ownership, persistence and access as the agent user. | Stop before exposing the port if the required workspace is unusable. |
| Configure inference access | Optional named policy for an existing provider, deployment, workload identity and allowed egress destinations. Apply before exposing tools. | Deny unapproved egress and report the missing configuration. |
| Discover or register | Prefer the host's existing models. Only on explicit opt-in and an empty or matching host, reuse [model registration](../packages/remote-ahp/src/registration.ts) on its own connection. | Preserve existing sources. Offer connection without registration and an explicit retry. |
| Verify capability | List available agents and models. Run a billable test prompt only on request. | Keep the workspace and distinguish model authorization from ingress failure. |

Hooks accept validated data, never arbitrary shell commands from workspace settings. No fixed model, inference key or Foundry account in the connection contract. Keep inference credentials separate from both connection tokens.

## Proposed recovery and delivery improvements

Record the operation ID, owner, sandbox resource ID, last verified step and credential version in a restricted local journal. Keep secrets out of it. Take a per-sandbox lock. On retry, read back actual resources before changing them. If ownership is ambiguous, stop and show the operator what to inspect. After a failed setup, close any port we opened, restore egress, remove staging files and offer resume or cleanup. Never delete an adopted sandbox. Preserve the recovery record until cleanup is verified. On resume after suspension, check the host, key version and current port assignment again.

| Increment | Exit test |
| --- | --- |
| 1. Packaged public and private connectivity | Run the packaged clients against mock endpoints. Reject malformed maps, cross-route fallback, incorrect DNS, wrong tokens and credential leakage. Existing private maps and direct URLs still work. |
| 2. Self-service setup | Install the VSIX on a clean workstation. Prepare an empty sandbox, connect without a key prompt, reload the editor and reconnect. Repeat without Foundry. Inject cancellation after each mutation and verify safe recovery. |
| 3. Managed assignment | Prove that the assigned developer can connect without provisioning privileges. Deny another principal with the correct key and the correct principal with a wrong key. Rotate, revoke and verify active connections end. |
| 4. Demo convergence | Run the default demo through the shipped setup and bridge. Verify one approved tool turn with optional inference. Repeat private connectivity from a routed workstation without a relay. Check cleanup and access logs for exposed secrets. |

Run offline tests on every change. Keep billable Azure tests opt-in. A listener starting locally or a successful demo-only client is insufficient evidence for the packaged extension.

**Decisions before implementation** include the host distribution and update policy, the supported remote process supervisor, the owner of assignment expiry, and how platform teams authenticate assignment metadata and scope vault access. Until managed delivery and revocation are proven, limit the first release to self-service sandboxes.
