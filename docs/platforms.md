# Desktop installation

| Use | Artifact | Requirements |
| --- | --- | --- |
| VS Code desktop | `remote-ahp-<version>.vsix` | VS Code 1.151 or later on Windows, macOS or Linux. The editor supplies the runtime. |
| VS Code Insiders | `remote-ahp-insiders-<version>.vsix` | [Enable the proposed API](../extensions/vscode/docs/insiders.md#install-and-connect) for this ID and run Connect inside Agents. |
| CLI and embedded library | `remote-ahp-core-<version>.tgz` | Node.js 22 or later. CI uses Node.js 24. |
| ACA workspace provisioning | `remote-ahp-aca-provisioning-<version>.tgz` | Node.js 22 or later. Use a delegated gateway credential for Managed Mode or a sandbox management credential for Direct Mode. |
| Disposable demo operator | [Launcher](../demos/vscode-aca/run) in the checkout | macOS or Linux, Node.js 24, npm and Azure CLI. |

## Install from source

Use Node.js 24 and npm to install dependencies and build both VSIX files. The ACA build includes the shared sandbox provider library. Keep the source directories together while building.

```sh
npm --prefix packages/remote-ahp ci --ignore-scripts
npm --prefix packages/aca-provisioning ci --ignore-scripts
npm --prefix extensions/vscode ci --ignore-scripts
npm --prefix extensions/vscode run package
version=$(node -p "require('./extensions/vscode/package.json').version")
code --install-extension "dist/remote-ahp-$version.vsix" --force
```

The package step creates both VSIX files in `dist/`. The last command installs the Marketplace edition. For in-memory registration follow the [Insiders setup](../extensions/vscode/docs/insiders.md#install-and-connect) instead. Reload existing editor windows after installation. Clear any obsolete executable override before testing either integrated provider. The [Azure CLI option](../extensions/vscode/docs/setup.md#azure-cli) needs a local `az` installation on the extension host’s PATH.

To build only the CLI and library from the repository root, install the core lockfile, then run

```sh
mkdir -p dist
(cd packages/remote-ahp && npm pack --pack-destination ../../dist)
version=$(node -p "require('./packages/remote-ahp/package.json').version")
npm install --global "./dist/remote-ahp-core-$version.tgz"
remote-ahp --help
```

Use a project-local install to [embed the library](../packages/remote-ahp/#embed-the-library). The tarball needs access to its npm dependencies at installation time. Use your approved registry or mirror. Check PATH for older copies of the same command before troubleshooting.

[Sandboxes](../extensions/vscode/docs/setup.md#sandboxes) in VS Code defaults to [OpenShell](../infra/openshell/README.md) in a fresh profile built from this checkout. The published 0.13.0 build defaults to ACA Managed Mode. For ACA, use your team’s gateway or explicitly choose Direct Mode with a separate group. Both VSIX files bundle the [provider interfaces](architecture.md#sandbox-providers) and [Azure adapter](../packages/aca-provisioning/). The standalone CLI connects to existing hosts. For a full development checkout including the [demo](../demos/vscode-aca/), run `bash scripts/install.sh`.

## CI artifacts

The [desktop workflow](../.github/workflows/clients.yml) targets macOS ARM64, Windows x64, Linux x64 and Linux ARM64. Download `remote-ahp-vscode` for the Marketplace edition or `remote-ahp-vscode-insiders` for the experimental edition. The CLI and provisioning artifacts are `remote-ahp-node` and `remote-ahp-aca-provisioning`. Local testing, [Insiders GitHub prereleases](../extensions/vscode/docs/insiders.md#distribute-an-insiders-build) and [Marketplace publishing](../extensions/vscode/docs/setup.md#publish-a-marketplace-release) are separate operations.

## Windows VDI

Use the VSIX through your managed software channel. For the Microsoft provider, confirm the approved tenant, application and redirect URI. For Azure CLI, verify that local user sign-in and CLI credential storage are allowed on the managed desktop. Profiles must retain Secret Storage for reuse across logins. On non-persistent desktops verify this with your platform team. Protect the directory holding any assignment files with the current user's ACL.

For private ACA, verify DNS and TCP 443 from the VDI. A VPN on a separate device may give the VDI no access. If you need the CLI, install Node separately and pass the host key through a private process pipe. Production VDI sign-in, private access and corporate proxy policies need an environment-specific test.
