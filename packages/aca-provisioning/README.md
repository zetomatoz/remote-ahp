# ACA workspace provisioning

`@remote-ahp/aca-provisioning` is a standalone Node.js library for creating one short-lived Agent Host in an **existing East US 2 sandbox group**. A platform service, operator or editor can call it. It does not import VS Code, start a CLI, read the user's settings or select an identity.

The [demo operator](../../demos/vscode-aca/src/demo.ts) creates disposable public infrastructure or checks a private foundation. The [VS Code adapter](../../extensions/vscode/src/sandboxes/aca.ts) uses a pre-existing group with [VS Code Microsoft sign-in or Azure CLI](../../extensions/vscode/docs/setup.md#before-creating-a-sandbox). The adapter supplies the selected credential to the library. Both VSIX files include the library and assets in a separate provider module. The [connection library](../remote-ahp/) and CLI stay independent of sandbox management.

## Calling the library

Install from the local tarball built by `bash scripts/check.sh`. Use Node.js 22 or later at runtime and Node 24 to build and test. The caller must authorize the group and route, obtain the intended developer's tenant and object IDs, and provide a **management** credential for the sandbox group. Use the developer's ingress session only when connecting.

```ts
import { createProvisioner, type Group, type Plan } from '@remote-ahp/aca-provisioning';
import type { TokenCredential } from '@azure/core-auth';

export async function prepare(credential: TokenCredential, group: Group, plan: Plan) {
    const workspaces = createProvisioner(credential, group);
    const entry = await workspaces.provision(plan);
    return { fix: entry };
}
```

`Group` contains `subscriptionId`, `resourceGroup` and `sandboxGroup`. The optional `labelKey` defaults to `remote-ahp`. The demo uses `demo` to keep existing recovery records usable. Use the same key for cleanup. The return value above is a single-entry [session map](../../docs/connect.md#session-map). The key never appears in the result. Supply these [plan fields](src/workspace.ts).

| Field | What the caller supplies |
| --- | --- |
| `developer` | The one authorized `tenantId` and `objectId`. The operator can be a different principal. |
| `route` | Explicit `{ network: 'public' }` or `{ network: 'private', domain, ip, vnetConnection }` from a verified private group. Verify the private endpoint and network before calling. |
| `checkpoint(owner)` | Persist a restricted recovery record before creation and update it with the sandbox ID immediately afterwards. Save both writes before resolving. |
| `saveKey(entry, key)` | Persist the key for the verified destination. The VS Code adapter uses Secret Storage. The demo writes a private file. Never log the callback arguments. |
| `progress(phase)` | Optional fixed phase labels for creation, host setup, ingress verification and credential storage. |
| `rolledBack()` | Optional callback to clear local records after the library confirms rollback. Keep recovery data if removal fails. |
| `signal` | Optional cancellation signal. Cancellation triggers rollback with an independent deadline. |
| `environment` | Optional [workspace profile](../../docs/workspace-profiles.md) settings. Omit for `azure-dev`, the pinned base container, `acadev` and `/workspace`. |
| `files` | Optional named byte buffers for individual files under the selected workspace folder. Relative paths and size limits are enforced. |
| `caller` | Verified Git author name and email. Required only for `git.author: "developer"`. Commit attribution grants no network rights. |
| `foundry` | Optional account and user-assigned identity resource ID. Private deployments must also specify `privateIp`. Runtime egress defaults to deny. The profile can independently enable Git and package routes. |

To offer **Create from File**, call `loadProfile(absolutePath)` and review its returned `environment` and `files` with the user. Pass the same in-memory snapshot to `provision({ ...plan, ...profile })`. Check `workloadIdentities(profile.environment)` against the group and get the caller from the authenticated session. The [schema](sandbox.schema.json) describes the file format. The caller chooses whether to register `environment.model` with the [connection library](../remote-ahp/) on each connection.

`provision` installs the [bootstrap assets](assets/), closes setup egress, runs the approved container setup and creates a fresh 32-byte key. It passes only a verifier to the [outer listener](src/ingress.ts). Agent Host receives a separate internal token through stdin. The library reads back the Entra policy before calling `saveKey`. The sandbox requests a 15-minute idle suspension and one-hour deletion. This is a disposable environment. Export work before teardown. The caller should clean up any local credential it stored if provisioning fails.

On setup failure the library attempts deletion. Keep the ownership record until cleanup is confirmed. Recreate the provisioner for the same group and call `await workspaces.remove(owner)` for teardown or recovery. It verifies the label and recorded ID before deleting. A missing sandbox is safe to retry. `isEmpty()` checks the entire group. `countResponses(owner, account)` counts allowed HTTPS POSTs to the specified Foundry Responses endpoint.

## SDK and tests

The [Azure quickstart](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) describes an earlier API. The pinned [SDK](package.json) is version `2.0.0-beta.2`. It uses `SandboxGroupClient.sandboxes.create` followed by explicit state checks. Group creation and role assignment use [Azure Resource Manager](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-bicep) in the operator layer. No standalone `aca` executable is required.

```sh
npm ci --ignore-scripts
npm test
npm pack
```

[Offline tests](test/workspace.test.ts) use the real SDK with an in-memory HTTP transport. They verify request serialization, the key handoff, public and private policies, cancellation and cleanup. The [live .NET test](../../demos/dotnet/) creates and removes one billable sandbox. For a custom boot disk, operators can call [importAcrDisk](src/index.ts) separately before selecting a ready disk ID.
