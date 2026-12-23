# Choose the sandbox environment

**Start with no file.** Remote AHP boots a Linux microVM from the public `azure-dev` disk. Inside that VM it starts one Docker container called `ahp-workspace` using a [pinned Microsoft base image](../packages/aca-provisioning/src/environment.ts). Agent Host works as `acadev` in `/workspace`. The [architecture diagram](architecture.md#where-the-workspace-lives) shows what you see from the portal and from Agents.

| I want to… | What to select in **Sandboxes...** |
| --- | --- |
| Keep the default environment | **Create Sandbox...** with the workspace profile setting empty |
| Replace only the developer container | **Create from File...** → a trusted `devcontainer.json` or `.devcontainer.json` |
| Include project files, packages, Git or model settings | **Create from File...** → a `sandbox.json` like [the .NET demo](../demos/dotnet/sandbox.json) |
| Reuse my choices | **Configure Sandbox Defaults...** → set `workspaceProfile` to an absolute path in [User settings](../extensions/vscode/docs/setup.md#sandbox-defaults) |
| Ignore all defaults once | **Create with Other Settings...** |

**Create from File...** replaces the profile for this request and keeps your group and inference defaults. The editor never automatically runs a profile from the opened repository. Check **Show details** before approval. A profile may upload files, run code and allow network requests under a workload identity. Editing the file later affects only future creations. Connecting to a saved sandbox never reruns it.

## Compose a workspace

Both files accept JSON with comments and trailing commas. The [JSON schema](../packages/aca-provisioning/sandbox.schema.json) provides completions in VS Code. The [loader](../packages/aca-provisioning/src/profile.ts) reads the selected local files and validates the configuration before creation. It never follows a schema URL or expands workstation environment variables.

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

### Which devcontainer.json fields work?

This is a bounded, image-based subset of the [Dev Container specification](https://containers.dev/implementors/json_reference/). It runs remotely during provisioning. Your workstation does not need Docker or the Dev Containers extension.

| Property | Behavior |
| --- | --- |
| `image` | Required. Use `mcr.microsoft.com/devcontainers/<image>` with a tag or SHA-256 digest. Prefer a tested Linux amd64 digest. The image needs Bash, Git, user and CA tools and a compatible VS Code runtime. |
| `remoteUser` | `acadev` by default or `vscode`. Setup checks for a non-root account and its home directory. |
| `workspaceFolder` | `/workspace` by default or `/workspaces/<name>`. The folder lives in Docker. |
| `containerEnv` | Only simple values for `DOTNET_NOLOGO`, `DOTNET_CLI_TELEMETRY_OPTOUT`, `DOTNET_SKIP_FIRST_TIME_EXPERIENCE`, `LANG`, `TZ` and `NODE_ENV`. |
| `postCreateCommand` | A shell string or an argument array. Runs once as the container user after the files, Git, NuGet and runtime egress rules are in place. Failure triggers rollback. |
| `name`, `$schema`, `customizations`, `portsAttributes` | Accepted as metadata. They install no editor extensions and expose no ports. |

Unknown options fail validation. Dockerfile builds, Compose, Features, mounts, Docker socket forwarding, privileged options, arbitrary environment injection, local initialization commands and additional lifecycle hooks are unsupported. Choosing a container file alone uploads no project. Its setup command must work in an empty folder. The [.NET sample](../demos/dotnet/) includes the project through `sandbox.json`.

## Who is acting?

```mermaid
flowchart TB
    user["Signed-in developer"] --> graph["Graph identifies the user for the port"]
    graph --> port["ACA admits this tenant and user"]
    graph -.->|Only for developer attribution| git["Git author name and email"]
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

Wait for **Ready** in the group inventory. Put `"diskImage": { "id": "<disk-image-guid>" }` in the profile. Use `name` for a public disk and `id` for a custom disk. The ACR import supplies the outer VM disk. The inner `devcontainer.json` still selects a Microsoft dev container image. The extension never requests an ACR password or performs a registry import automatically.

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
