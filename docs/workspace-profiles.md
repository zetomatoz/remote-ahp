# Choose the sandbox environment

These project settings apply when you [select Direct Mode](../extensions/vscode/docs/sandboxes.md#direct-mode). In [Managed Mode](enterprise.md), the default for new setups since 0.12.0, a platform gateway supplies the repository, image, network and limits. Repository files cannot change that profile or select a credential destination.

**Start with no file.** Remote AHP boots an ACA sandbox from the public `azure-dev` disk. Inside the sandbox it starts one Docker container called `ahp-workspace` using a [pinned Microsoft base image](../packages/aca-provisioning/src/environment.ts). Agent Host works as `acadev` in `/workspace`. The [architecture diagram](architecture.md#where-the-workspace-lives) shows what you see from the portal and from Agents.

| I want to… | What to select in **Sandboxes...** |
| --- | --- |
| Keep the default environment | **Create Sandbox...** with the workspace profile setting empty |
| Replace only the developer container | **Create from File...** → a trusted `devcontainer.json` or `.devcontainer.json` |
| Start from [private Azure Repos](#private-azure-repos) | **Create from Git...** → HTTPS URL → confirm the account and repository |
| Start from a public GitHub repository | **Create from Git...** → the HTTPS URL |
| Include local edits | **Create from Folder...** → the project directory |
| Select a ref, machine, package access or AI preferences | **Create from File...** → [remote-ahp.yaml](../demos/dotnet/remote-ahp.yaml) |
| Reuse an existing JSON profile or private repository integration | **Create from File...** → [sandbox.json](../demos/dotnet/sandbox.json) |
| Reuse my choices | **Configure Sandbox Defaults...** → set `workspaceProfile` to an absolute path in [User settings](../extensions/vscode/docs/setup.md#sandbox-defaults) |
| Ignore all defaults once | **Create with Other Settings...** |

**Direct Mode** includes developer sign-in for private Azure Repos, YAML, public GitHub and local folders in both editions. These choices keep the user's group and inference defaults and replace the source for one creation. Opening a repository or reconnecting never starts discovery. Version 0.8.0 accepts the [older JSON format](#existing-json-profiles) and direct container files.

## One project entry point

Choose **Create from Folder...** on [demos/dotnet](../demos/dotnet/) to try this example. The [entry file](../demos/dotnet/remote-ahp.yaml) is optional. A folder or Git URL alone also works.

```yaml
version: 1
source:
  directory: .
sandbox:
  aca: remote-ahp.sandbox.yaml
ai: remote-ahp.ai.yaml
```

| Who chooses | Where it belongs |
| --- | --- |
| Platform team | Existing group, region, identities, network and access policy. Use [infrastructure as code](../infra/main.bicep) or the team's usual deployment method. |
| Developer | Sign-in and group ID in [machine settings](../extensions/vscode/docs/setup.md#sandbox-defaults). Keep the approved VNet connection and inference identity here too. |
| Project | Source, optional container override, provider manifest and AI preferences in `remote-ahp.yaml`. |
| ACA adapter | Check the existing group, resolve the effective machine, enforce a protected port and request deletion after an hour. |
| Development container | The toolchain, working directory and project setup command. Package feeds belong with project tooling. |

```mermaid
flowchart TB
    select["Choose a Git URL, folder or YAML file"] --> entry["Read the selected project's settings"]
    entry --> dc["Discover devcontainer.json"]
    dc --> plan["Check the machine, group and requested access"]
    plan --> review["Review the exact revision or local upload list"]
    review -->|Approve cost and permissions| vm["Create one sandbox in the existing group"]
    vm --> container["Start one developer container"]
    container --> rules["Verify runtime network rules"]
    rules --> source{"Source"}
    source -->|Git| checkout["Fetch the approved commit"]
    source -->|Folder| snapshot["Use the reviewed files staged during setup"]
    checkout --> setup["Run postCreateCommand once"]
    snapshot --> setup
    setup --> ready["Start Agent Host and verify access"]
    ready --> connect["Save the connection for reconnect"]
```

With **Create from File...**, paths to the native manifest and AI file are relative to the selected YAML file. The default source is the directory containing that file. Set `source.directory` to a child directory or use `source.git`. Within the resulting project root, Remote AHP looks for `.devcontainer/devcontainer.json` and `.devcontainer.json`. If both exist, choose one explicitly with `devcontainer: .devcontainer/devcontainer.json`. The same field can point at a nonstandard relative location such as `.devcontainer/api/devcontainer.json`. With neither file the pinned base image applies. An invalid or unsupported definition stops setup.

**A build context answers a different question.** Docker's `build.context` selects the inputs for building an image. A project can have one build context and a different workspace. Remote AHP uses the chosen project root for source files. It supports prebuilt images only. Choosing a bare `devcontainer.json` still creates an empty workspace.

### Git

Choose **Create from Git...** for the default branch. To select a revision and a folder in a larger repository, use this [local launch file](../demos/dotnet/remote-ahp.git.yaml).

```yaml
version: 1
source:
  git: https://github.com/zetomatoz/remote-ahp.git
  ref: vscode-v0.8.0
  subdirectory: demos/dotnet
sandbox:
  aca: remote-ahp.sandbox.yaml
ai: remote-ahp.ai.yaml
```

**Public GitHub checkout**

1. The workstation requests public metadata from `api.github.com` and reads configuration from `raw.githubusercontent.com` at the resolved commit. The extension sends no sign-in token to GitHub. Check the commit, image and setup command. Network or rate-limit failures stop creation.
2. After approval, Git inside the sandbox fetches that commit into a shallow checkout on a local `main` branch. The egress policy allows discovery and fetch for just that repository. It grants no push. No local project files are uploaded. The whole revision is checked out, including files outside `subdirectory`.
3. The setup command and Agent Host start in the chosen subdirectory. For the example, open `/workspace/demos/dotnet`. Reconnecting retains edits and never fetches a new revision.

A direct URL or folder automatically checks for `remote-ahp.yaml` at the selected root. That file may omit `source` or use `directory: .`. It cannot switch your selection. An explicitly chosen launch file controls its own machine and AI configuration. It never merges a second launch file from the checkout. Do not embed credentials. SSH, submodule initialization and Git LFS downloads are outside this workflow. The [existing JSON integrations](#private-azure-integrations) cover Azure Repos with a managed identity and private GitHub.

### Private Azure Repos

You can start from an empty workstation with VS Code, Remote AHP and your normal [sign-in](../extensions/vscode/docs/setup.md#before-creating-a-sandbox). The signed-in developer needs **Read** on the repository. A sandbox group role alone grants no source access.

1. Copy the HTTPS URL from **Clone** in Azure Repos. In either edition, open **Sandboxes... → Create from Git...** and paste a URL such as `https://dev.azure.com/fabrikam/Tools%20Team/_git/Payments`. An organization prefix such as `fabrikam@` is stripped. Use Azure DevOps Services on `dev.azure.com`. Passwords, PATs, query strings, custom ports, redirects, alternate hosts and on-premises servers are unsupported.
2. Choose **Read repository** only if the account and URL are correct. This permits a read of the default revision and configuration. The workstation uses the selected Azure CLI or VS Code Microsoft account. Failure to sign in or read the project stops setup.
3. Review **Create billable sandbox**, including the exact commit, image, commands and outbound access. Approval lets Git in the sandbox fetch that revision. Your workstation relays Git data in memory and needs connectivity to Azure DevOps and the ACA management WebSocket during transfer. You need neither a local Git installation nor a local clone.
4. Connect to the suggested folder. Work and commit locally in the sandbox. Disconnect and reconnect by name to retain edits. Export your work before deletion. This one-time checkout gives the agent no ongoing pull, push or Azure Artifacts access.

For a specific branch, tag, commit or folder, select **Create from File...** with a local `remote-ahp.yaml`. This file can live outside the repository.

```yaml
version: 1
source:
  git: https://dev.azure.com/fabrikam/Tools%20Team/_git/Payments
  ref: feature/invoices
  subdirectory: services/invoices
```

Omit `ref` for the default branch. Use a branch name, `refs/heads/name`, `refs/tags/name` or a full 40-character commit ID. Git fetches one revision of the **whole repository**. The subdirectory selects where to discover the container and start work. Local edits are on `main`. The transfer allows five minutes, up to 8 MiB of advertised refs and 256 MiB per Git response. For ongoing managed-identity access, see [Azure Repos and Azure Artifacts](#azure-repos-and-azure-artifacts).

The [credential flow](architecture.md#private-azure-repos-checkout) keeps the developer bearer on the workstation. Review the code and the sandbox group’s access controls before sending private source to the group. Project commands, the agent and administrators with sandbox access can read that source.

### Local folder

A snapshot includes uncommitted changes. Open **Show details** before approving to check every filename. The adapter sends the in-memory bytes it reviewed once. Later edits on either side stay on that side.

- Use `.gitignore` in each directory and a root `.remote-ahpignore` for additional exclusions. Both use Git-style patterns. Exclusions win across files. See the [sample allowlist](../demos/dotnet/.remote-ahpignore).
- Remote AHP skips Git history, `node_modules`, editor settings, its YAML files and referenced sidecars, and common credential names such as `.env`, `.ssh`, `.npmrc` and `*.pem`. These safeguards cannot detect arbitrary secrets. Select only a trusted project, never your home folder.
- The uploader accepts up to 100 regular files, 1 MiB each and 4 MiB total, with up to eight simple path segments. Exclude links, special files, build output and unsupported names. For larger projects, prefer Git.
- References must stay below their root. Duplicate keys, aliases, explicit tags, ambiguous sources, secret fields and unsupported settings stop creation. No environment expansion or remote YAML includes are evaluated.

### Native ACA manifest

The [sample machine file](../demos/dotnet/remote-ahp.sandbox.yaml) uses the [ACA sandbox manifest](https://sandboxes.azure.com/docs/sandboxes/sandboxes#declare-it-in-yaml) directly. It describes **one new sandbox**. Your existing group supplies the region. To keep everything in one file, put the same mapping inline under `sandbox.aca` and the AI mapping under `ai`.

```yaml
version: 1
sandbox:
  aca:
    disk: azure-dev
    resources: {cpu: 2000m, memory: 4096Mi}
    lifecycle:
      autoSuspendPolicy: {enabled: true, interval: 900, mode: Disk}
    egressPolicy:
      defaultAction: Deny
      trafficInspection: Full
      rules:
        - name: public-package-reads
          match: {host: api.nuget.org, methods: [GET, HEAD]}
          action: {type: Allow}
ai:
  harness: copilot-cli
  inference: foundry
  model: gpt-5-nano
```

The adapter checks the [unmodified CLI schema](../packages/aca-provisioning/src/aca-manifest.schema.json) locally and accepts a [limited subset](../packages/aca-provisioning/src/manifest.ts). Use `aca sandbox validate --file demos/dotnet/remote-ahp.sandbox.yaml` for an optional standalone check. The extension uses the TypeScript SDK. Running `aca sandbox apply` would create an extra sandbox.

| Native property | Supported behavior |
| --- | --- |
| `disk` or `diskId` | One public name or imported private disk GUID. Default `azure-dev`. A custom disk needs the [bootstrap tools](#boot-a-disk-from-azure-container-registry). |
| `resources` | CPU in `m` and memory in `Mi`, optionally disk capacity in `Gi`. Default `2000m` and `4096Mi`. The adapter caps requests at 16 vCPUs, 64 GiB memory and 256 GiB disk. Azure determines available combinations and quota. |
| `lifecycle.autoSuspendPolicy` | Enabled disk suspension after 60–3600 idle seconds. Default 900. The SDK also requests deletion one hour after creation. |
| `labels` | Up to ten descriptive labels. Remote AHP reserves ownership labels for recovery. |
| `customerVnetConnectionName` | Must match the operator-approved `vnetConnection` in user settings. Outbound networking is independent of the IP and DNS used for private ingress. |
| `egressPolicy` | Deny by default. Up to 12 reviewed HTTPS GET or HEAD rules for exact hosts with optional paths. Full inspection. Host wildcards, arbitrary transforms and project-supplied identities are rejected. |

The sandbox starts with no exposed ports. Setup temporarily permits Microsoft image and Agent Host downloads. The adapter replaces those permissions with the reviewed runtime rules, including selected Git and model access, before running project code. The project cannot supply a region, management URL, port, deletion policy, group, credential or identity. Any process in the sandbox can use approved network access, including the project setup command.

### AI preferences

The [sample AI file](../demos/dotnet/remote-ahp.ai.yaml) selects the supported `copilot-cli` harness, `foundry` inference and a model deployment. Optional fields are `displayName`, `maxInputTokens`, `maxOutputTokens` and `effortLevel`. Omit `ai` to use the normal defaults. Unsupported combinations stop setup. The signed-in developer chooses whether to grant inference through an existing account and attached managed identity. **No model registration** permits a connection-only test. The extension saves the selected model with the assignment. A model name alone grants no access.

## Which devcontainer.json fields work?

This is a bounded, image-based subset of the [Dev Container specification](https://containers.dev/implementors/json_reference/). It runs remotely during provisioning. Your workstation does not need Docker or the Dev Containers extension.

| Property | Behavior |
| --- | --- |
| `image` | Required. Use `mcr.microsoft.com/devcontainers/<image>` with a tag or SHA-256 digest. Prefer a tested Linux amd64 digest. The image needs Bash, Git, user and CA tools and a compatible VS Code runtime. |
| `remoteUser` | `acadev` by default or `vscode`. Setup checks for a non-root account and its home directory. |
| `workspaceFolder` | `/workspace` by default or `/workspaces/<name>`. The folder lives in Docker. |
| `containerEnv` | Only simple values for `DOTNET_NOLOGO`, `DOTNET_CLI_TELEMETRY_OPTOUT`, `DOTNET_SKIP_FIRST_TIME_EXPERIENCE`, `LANG`, `TZ` and `NODE_ENV`. |
| `postCreateCommand` | A shell string or an argument array. Runs once as the container user after source files, Git and runtime egress rules are in place. Failure triggers rollback. |
| `name`, `$schema`, `customizations`, `portsAttributes` | Accepted as metadata. They install no editor extensions and expose no ports. |

Unknown options fail validation. Dockerfile builds, Compose, Features, mounts, Docker socket forwarding, privileged options, arbitrary environment injection, local initialization commands and additional lifecycle hooks are unsupported. Choosing a container file alone uploads no project. Its setup command must work in an empty folder. The [.NET sample](../demos/dotnet/) includes the project through `remote-ahp.yaml`.

## Existing JSON profiles

The older `sandbox.json` and `devcontainer.json` accept JSON with comments and trailing commas. The [JSON schema](../packages/aca-provisioning/sandbox.schema.json) provides completions in VS Code. The [loader](../packages/aca-provisioning/src/profile.ts) reads the selected local files and validates the configuration before creation. It never follows a schema URL or expands workstation environment variables.

```json
{
  "version": 1,
  "diskImage": { "name": "azure-dev" },
  "devcontainer": ".devcontainer/devcontainer.json",
  "files": [".gitignore", "Hello.csproj", "Program.cs"],
  "git": { "author": "agent" },
  "nuget": { "public": true },
  "copilot": { "includeCoAuthoredBy": true, "disableAllHooks": true },
  "model": { "deployment": "gpt-5-nano", "displayName": "ACA Foundry nano" }
}
```

Only `version` is required in a workspace profile. Omit `devcontainer` to keep the original base container with any of the other options. `files` is a list of individual files relative to the profile. They retain their paths inside the container. Remote AHP does no two-way synchronization. It accepts up to 100 files, 1 MiB per file and 4 MiB total, with up to eight simple path segments. It rejects parent paths, symbolic links, `.git`, `.env` and common private key filenames. This cannot detect arbitrary secrets. Review the files and never include credentials.

## Who is acting?

```mermaid
flowchart TB
    user["Signed-in developer"] --> directory["Graph identifies the user for the port"]
    directory --> port["ACA admits this tenant and user"]
    directory -.->|Only for developer attribution| git["Git author name and email"]
    agent["Agent or approved command"] --> git
    agent --> proxy["ACA checks the outbound host, path and method"]
    proxy -->|Foundry identity| model["Responses endpoint on one account"]
    proxy -->|Azure DevOps identity| repo["One Azure Repos repository"]
    proxy -->|Feed reader identity| packages["One Azure Artifacts feed"]
    proxy -->|Group secret reference| github["One GitHub repository"]
```

- **Caller.** VS Code identifies the signed-in user with Microsoft Graph. The adapter checks the group in Azure Resource Manager and verifies that the selected managed identities are attached. The developer's bearer token stays out of the development environment.
- **Commit author.** The default Git name is `Remote AHP Agent` with `remote-ahp-agent@users.invalid`. Provide `git.agent.name` and `git.agent.email` for a team bot. Set `git.author` to `developer` only if the user wants their Graph name and email recorded in commits. Automation can supply a verified `caller` explicitly. The library rejects missing attribution when developer mode is requested.
- **Network identity.** [ACA egress transforms](https://sandboxes.azure.com/docs/sandboxes/sandbox/egress) attach a token or referenced secret to the selected requests outside the sandbox. Any process in the sandbox can exercise the allowed operations. Use narrowly scoped identities and policies. Changing a Git author does not delegate the user's Azure access, sign the commit or prove who wrote it. The remote records the authorized workload or app as the pusher.
- **No automatic publishing.** Without a remote, setup initializes a local repository. With a remote and no seed files, it clones the repository. With seed files it initializes a new repository and adds `origin`. Setup itself makes no commits or pushes. Review setup commands and repository hooks before allowing write access.

## Copilot CLI and Foundry

Setup writes the supported [Copilot CLI preferences](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference) to `~/.copilot/settings.json`. Co-author attribution is on and hooks are disabled by default. `effortLevel` can be `low`, `medium` or `high` when supported by the chosen model. These are preferences. The host and client still determine tool approval behavior.

Choose an existing Foundry account and managed identity separately at creation. The optional `model` block controls [model registration](connect.md#foundry) for that account. Defaults are `gpt-5-nano`, 120000 input tokens and 4096 output tokens. Override `deployment`, `displayName`, `maxInputTokens` and `maxOutputTokens` to match an existing Responses deployment. Reconnect reuses those values. Registration does not deploy a model, select it for every chat or verify inference. Without a Foundry selection the model block grants no access. The egress rule allows POST to the account's `/openai/v1/responses` path. Scope identity permissions separately because multiple deployments can share that path.

## Private Azure integrations

The [.NET demo](../demos/dotnet/) exercises public NuGet and local Git. Its optional [prompt check](../demos/dotnet/#send-a-prompt-to-foundry) also verifies a real Copilot CLI response through Foundry and reads the chat after reconnect. The private examples below show supported request shapes tested with simulated services. Verify your tenant permissions, routes, registry image and feed redirects in a test group before using them for real work.

### Boot a disk from Azure Container Registry

Import a trusted OCI image once into the sandbox group using its [disk images](https://sandboxes.azure.com/docs/sandboxes/disk-images) page or the provisioning library. The import creates a durable group resource with its own cost and lifecycle. Give a dedicated attached identity pull access to the ACR repository. For a private registry, supply its existing sandbox VNet connection. The disk must boot with a running Docker engine, Node.js, Bash, `setpriv`, curl, tar, SHA-256 tools and the ACA proxy CA in the expected location. An ordinary application image may lack those prerequisites.

```ts
import { importAcrDisk } from '@remote-ahp/aca-provisioning';

const result = await importAcrDisk(managementCredential, group, {
    image: 'teamregistry.azurecr.io/sandboxes/boot@sha256:<64-lowercase-hex-digits>',
    name: 'team-boot',
    identityResourceId: pullIdentityResourceId,
    vnetConnection: 'registry-network'
});
```

Wait for **Ready** in the group inventory. Set `diskId: <disk-image-guid>` in the native ACA manifest or `"diskImage": { "id": "<disk-image-guid>" }` in an older JSON profile. The ACR import supplies the sandbox disk. The inner `devcontainer.json` selects the Microsoft dev container image. The extension never requests an ACR password or performs a registry import automatically.

### Azure Repos and Azure Artifacts

Add the [managed identities to your Azure DevOps organization](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/service-principal-managed-identity?view=azure-devops). Grant only repository read or approved contribution access and feed reader access. Group attachment alone grants no repository or feed access. Replace the two identity placeholders with full Azure resource IDs in the group subscription.

```json
{
  "version": 1,
  "devcontainer": ".devcontainer/devcontainer.json",
  "git": {
    "author": "developer",
    "remote": {
      "provider": "azureRepos",
      "organization": "contoso",
      "project": "apps",
      "repository": "hello",
      "access": "read",
      "identityResourceId": "<repository-identity-resource-id>"
    }
  },
  "nuget": {
    "azureArtifacts": {
      "organization": "contoso",
      "project": "apps",
      "feed": "packages",
      "identityResourceId": "<feed-identity-resource-id>"
    }
  }
}
```

- **Repository.** This allows Git's HTTPS discovery and fetch operations on that path. Use simple path segments without spaces. `"access": "push"` additionally permits `git-receive-pack`. All sandbox processes, including setup, could then push with the effective rights of the repository identity. Use branch protections and remove force-push rights. Git LFS and submodule hosts need separate support.
- **Packages.** Setup configures `~/.nuget/NuGet/NuGet.Config` using source URLs only. Use `dotnet restore` without a public `--source` override. The .NET demo pins its command to the public source, so replace that command when using this example. Public reads require `"public": true`. Prefer a single trusted source for private packages or use NuGet package source mapping.
- **Redirects.** The private feed rule covers HTTPS GET and HEAD for one project-scoped NuGet v3 path. If the feed index uses GUIDs, also supply `projectId` and `feedId`. For signed redirects, list the exact approved `downloadHosts` under `azureArtifacts`. Only specific `blob.core.windows.net`, `vsblob.vsassets.io` and `vsblob.visualstudio.com` subdomains are accepted. Those requests strip Authorization and cookies. Other [Azure DevOps hosts](https://learn.microsoft.com/en-us/azure/devops/organizations/security/allow-list-ip-url?view=azure-devops) remain blocked. Avoid logging signed URLs.

### GitHub

Use the following `git.remote` object for a GitHub App installation credential. An operator must already have stored the base64 encoding of `x-access-token:<installation-token>` under the referenced key in a protected sandbox-group secret. Base64 does not protect a credential. Keep the value out of the profile and rotate it outside the sandbox. The egress rule sets the Basic authorization header for this repository only.

```json
{
  "provider": "github",
  "organization": "contoso",
  "repository": "hello",
  "access": "read",
  "secretId": "github-app",
  "secretKey": "GIT_BASIC"
}
```

The extension manages neither the group secret nor GitHub App token issuance. Denied routes, expired credentials and missing identity permissions do not trigger a fallback to a developer PAT or workstation Git configuration.
