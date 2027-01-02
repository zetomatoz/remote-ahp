# ACA workspace provisioning

`@remote-ahp/aca-provisioning` is a standalone Node.js library for creating one short-lived Agent Host in an **existing ACA sandbox group**. A platform service, operator or editor can call it. It does not import VS Code, start a local CLI, read editor settings or select an identity.

## Managed Mode

Choose ACA Managed Mode to use an existing provisioning gateway. New profiles built from this checkout default to [OpenShell](../../infra/openshell/README.md). Import `ManagedClient` and `managedTarget` from `@remote-ahp/aca-provisioning/managed` for the [operator-managed flow](../../docs/enterprise.md). The [Azure adapter](src/managed.ts) uses Node HTTPS fetch and the shared assignment validator. It supplies the four [provider interfaces](../sandboxes/README.md) through `azureManagedProviders`. The runtime is bundled in the ACA tarball.

The [VS Code adapter](../../extensions/vscode/src/sandboxes/managed.ts) supplies the delegated gateway token callback, consent UI, local journal and secure key store. Use `profile` and `credentials.status` before review. A missing connection uses `credentials.login` and, if needed, `credentials.confirm`. Pass the approved profile to `provision`. Persist each checkpoint so `remove` can reconcile a lost create response by request ID. Publish the host only after `saveKey` succeeds. Use `egress.grant` with `read`, `write` or `close` for explicit changes. Removal requires the original target and account. Reconnect uses the bridge independently of Git consent.

### Optional Managed Foundry

The [updated gateway](../../docs/managed-foundry.md) can supply `profile.foundry` with an account, deployment and exactly one authentication method.

- **Managed identity.** The adapter checks that `identityResourceId` is in the sandbox group's subscription and resource group. No personal model connection is required.
- **Delegated access.** The profile carries `authentication: 'delegated'` and an `applicationId` distinct from the provisioning API. After `client.profile(signal)`, use `client.inferenceCredentials(profile)` for separate browser consent. The extension never receives a Foundry bearer. See [usage by delegated caller](../../docs/delegated-usage.md).

For a delegated chat turn, call `client.checkInference(record, signal)` using the trusted original gateway and a silent token provider. It reads the profile and personal connection, rejects a different approved plan and retries at most one transient GET. It does not enroll a user, grant Git access or send model traffic. Both GETs have a 30-second deadline per attempt. The editor cancels the check on disconnect.

Provisioning rechecks required connections and pins the reviewed model and identity on create. Pass only the verified account and deployment to model registration on connect and reconnect. Keep Direct settings separate. `egress.grant(record, 'close', signal)` closes Git while preserving the model rule.

Existing gateways retain the `/enterprise` route. The [compatibility entry point](src/enterprise.ts) keeps the previous `EnterpriseClient` and its flat Git methods available. Teams can migrate clients without replacing their deployed gateway.

## Direct Mode

The [demo operator](../../demos/vscode-aca/src/demo.ts) creates disposable public infrastructure or checks a private foundation. The [VS Code adapter](../../extensions/vscode/src/sandboxes/aca.ts) uses a pre-existing group with [VS Code Microsoft sign-in or Azure CLI](../../extensions/vscode/docs/setup.md#before-creating-a-sandbox). The adapter supplies the selected credential to the library. Both VSIX files include the library and assets in a separate provider module. The [connection library](../remote-ahp/) and CLI stay independent of sandbox management.

### Calling the library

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

`Group` contains `subscriptionId`, `resourceGroup`, `sandboxGroup` and the existing group's region. After verifying the ARM resource ID and state, use `groupRegion(info.location, info.properties.managementEndpoint)`. Only older callers and recovery records without a region default to East US 2. Keep the region and `labelKey` (default `remote-ahp`) with the ownership record. The return value above is a single-entry [session map](../../docs/connect.md#session-map). The key never appears in the result. Supply these [plan fields](src/workspace.ts).

| Field | What the caller supplies |
| --- | --- |
| `developer` | The one authorized `tenantId` and `objectId`. The operator can be a different principal. |
| `route` | Explicit `{ network: 'public' }` or `{ network: 'private', domain, ip }`. Verify the private endpoint and network first. Either route can carry an approved outbound `vnetConnection`. |
| `checkpoint(owner)` | Persist a restricted recovery record before creation and update it with the sandbox ID immediately afterwards. Save both writes before resolving. |
| `saveKey(entry, key)` | Persist the key for the verified destination. The VS Code adapter uses Secret Storage. The demo writes a private file. Never log the callback arguments. |
| `progress(phase)` | Optional fixed phase labels for creation, host setup, ingress verification and credential storage. |
| `rolledBack()` | Optional callback to clear local records after the library confirms rollback. Keep recovery data if removal fails. |
| `signal` | Optional cancellation signal. Cancellation triggers rollback with an independent deadline. |
| `environment` | Optional [workspace profile](../../docs/workspace-profiles.md) settings. Omit for `azure-dev`, the pinned base container, `acadev` and `/workspace`. |
| `manifest` | Optional native ACA data from the [project reader](src/project.ts). `resolveMachine` checks the supported subset and returns effective disk, resources, idle policy, labels and read rules for approval. |
| `files` | Local snapshot bytes relative to the container workspace. An approved Git checkout and nonempty uploads are mutually exclusive. |
| `azureRepos` | Required only for developer-authorized Azure Repos. The callback receives a canonical repository URL and cancellation signal. Keep it outside serialized profiles. |
| `caller` | Verified Git author name and email. Required only for `git.author: "developer"`. Commit attribution grants no network rights. |
| `foundry` | Optional account and user-assigned identity resource ID. Private deployments must also specify `privateIp`. Runtime egress defaults to deny. The profile can independently enable Git and package routes. |

### Load and review a project

Use `loadProfile(absolutePath, signal)` for a selected YAML file, JSON profile or direct container definition. Use `loadProject({ directory }, signal)` for a local folder or `loadProject({ git, ref, subdirectory }, signal)` for a public GitHub project. Review the returned `sourceDirectory` or `environment.checkout`, `files`, `devcontainerPath`, `runtimeConfig(environment, caller)` and `resolveMachine(manifest, environment.diskImage)`. Keep paths and configuration out of logs. Use the same snapshot for `provision({ ...plan, ...profile })` after approval. Check `workloadIdentities(profile.environment)` against the group. The caller chooses whether to register `environment.model` with the [connection library](../remote-ahp/) on each connection.

The [manifest adapter](src/manifest.ts) validates the unmodified [schema](src/aca-manifest.schema.json) exported by `aca sandbox schema` with CLI `1.0.0-preview.5`. Review changes before updating the snapshot. Run `aca sandbox validate --file demos/dotnet/remote-ahp.sandbox.yaml` from the repo root for an optional check. The runtime needs no CLI or schema download. The [legacy schema](sandbox.schema.json) applies only to `sandbox.json`.

For a developer-authorized [Azure Repos checkout](../../docs/workspace-profiles.md#private-azure-repos), pass an `AzureReposToken` callback as the third argument of `loadProject` or `loadProfile` and as `plan.azureRepos` on `provision`. On the first call, confirm the canonical repository and account before returning an Azure DevOps access token. On the second, require that same repository and account. Honor the supplied abort signal. Keep this callback outside the project data, assignment and journal. The library requests no Git token for GitHub, local files or a legacy workload identity.

[The checkout helper](src/checkout.ts) runs Git inside the container. The [relay](src/azureRepos.ts) streams [smart HTTP](https://git-scm.com/docs/gitprotocol-http) responses via a non-terminal ACA SDK exec session. Both must finish before project setup. Test with `npm test` in this directory. The private repository fixture uses local Git and synthetic credentials.

`provision` installs the [bootstrap assets](assets/), closes setup egress, checks out the pinned commit if requested, runs the approved setup command and creates a fresh 32-byte key. It passes only a verifier to the [outer listener](src/ingress.ts). Agent Host receives a separate internal token through stdin. The library reads back the Entra policy before calling `saveKey`. Idle suspension defaults to 15 minutes. Deletion remains fixed at one hour from creation. Export work before teardown. The caller should clean up any local credential it stored if provisioning fails.

On setup failure the library attempts deletion. Keep the ownership record until cleanup is confirmed. Recreate the provisioner for the same group and call `await workspaces.remove(owner)` for teardown or recovery. It verifies the label and recorded ID before deleting. A missing sandbox is safe to retry. `isEmpty()` checks the entire group. `countResponses(owner, account)` counts allowed HTTPS POSTs to the specified Foundry Responses endpoint.

## SDK and tests

The [Azure quickstart](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-typescript-sdk) describes an earlier API. The pinned [SDK](package.json) is version `2.0.0-beta.2`. It uses `SandboxGroupClient.sandboxes.create` followed by explicit state checks. Group creation and role assignment use [Azure Resource Manager](https://sandboxes.azure.com/docs/sandboxes/quickstart/setup-bicep) in the operator layer. No standalone `aca` executable is required.

```sh
npm ci --ignore-scripts
npm test
npm pack
```

[Offline tests](test/workspace.test.ts) use the real SDK with an in-memory HTTP transport. They verify request serialization, the key handoff, public and private policies, cancellation and cleanup. The [live .NET test](../../demos/dotnet/) creates and removes one billable sandbox. For a custom boot disk, operators can call [importAcrDisk](src/index.ts) separately before selecting a ready disk ID.
