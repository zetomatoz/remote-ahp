# Managed sandbox providers

`@remote-ahp/sandboxes` coordinates Managed Mode for a trusted application. It has no runtime dependency on Azure, VS Code or an external Remote AHP service. Azure is the first production adapter. A [non-Azure fixture](test/lifecycle.test.ts) exercises the same lifecycle with a queue, a project name and a local socket.

## The four contracts

| Interface | Responsibility | Azure implementation |
| --- | --- | --- |
| `ProvisioningGateway` | Return an approved profile. Verify the target, request, owner and saved profile before reuse. | API Management (APIM) |
| `SandboxProvider` | Create and wait for a sandbox, check out the approved repository, start Agent Host, verify the destination and reconcile deletion. | APIM calls Azure Container Apps (ACA) |
| `CredentialProvider` | Check the personal Git connection, return a trusted browser consent link and confirm consent if needed. | APIM Credential Manager |
| `EgressProvider` | Open or close time-limited access to the approved repository for one sandbox. | APIM policy and ACA egress proxy |

The [contracts](src/index.ts) use the provider's own target, profile and destination types. The target and profile must be immutable, serializable and safe to journal. The host chooses trusted provider implementations. A repository cannot supply executable adapters, a gateway address or a token audience.

## How to integrate a provider

```ts
import { ManagedProvisioner } from '@remote-ahp/sandboxes';
import { azureManagedProviders } from '@remote-ahp/aca-provisioning/managed';

// The application's callback supplies a provisioning API token.
const providers = azureManagedProviders(target, getGatewayToken);
const client = new ManagedProvisioner(providers);
const profile = await client.profile(signal);
if (await client.credentials.status(signal) && await review(profile)) {
    await client.provision(profile, hooks);
}
```

The caller handles consent, review, cancellation, two recovery checkpoints and the secure key store. If a connection is missing, open the link from `credentials.login(signal)` after user approval, then recheck status. Use `credentials.confirm(code, signal)` only when required. Keep links, codes and keys out of logs.

1. The provisioner verifies the reviewed plan and connection. It journals a request ID before create, then the assigned sandbox ID.
2. It opens read access for checkout, closes it and only then starts the host with a verifier. The raw host key goes to `hooks.saveKey` after the provider verifies the destination.
3. On failure it tries to close access and remove the sandbox with a separate deadline for each operation. If creation lost its response, the provider must reconcile by request ID. Keep the journal until removal is confirmed.
4. For a new grant, review the request and call `client.egress.grant(record, 'read' | 'write' | 'close', signal)`. Revoke and remove remain available after Git consent expires. Reconnect uses the saved destination and host key independently.

To use another credential system, compose `new ManagedProvisioner({ ...providers, credentials, egress })` with your trusted implementations and deploy matching enforcement on the platform. The server must verify the owner, destination, Git operation and expiration before authorizing each request. A client adapter alone cannot change what an existing gateway trusts. The provisioner never asks for a developer Git token.

[Direct Mode](../aca-provisioning/README.md#direct-mode) has a separate workflow for user-supplied projects and management permissions. Both modes are registered in the [VS Code adapter registry](../../extensions/vscode/src/sandboxAdapters.ts). Only explicit user selection can start Direct setup.

## Build and test

Use Node 24. From the repository root run `npm --prefix packages/sandboxes ci --ignore-scripts` and `npm --prefix packages/sandboxes test`. Run `bash scripts/pack-providers.sh` after [installing the repository dependencies](../../scripts/install.sh) to build both tarballs and verify the Azure package includes this runtime.
