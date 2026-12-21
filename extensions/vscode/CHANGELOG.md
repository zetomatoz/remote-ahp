# Remote - AHP changelog

## 0.3.1

- Added the AI and Azure Marketplace categories alongside Other.
- Added search keywords for remote agents, self-hosted workspaces, Azure Container Apps Sandboxes and ACA Sandboxes.

## 0.3.0

- Improved WebSocket shutdown when a client or remote Agent Host disconnects.
- Added checks for invalid host URLs and authentication options before the extension prompts for a credential.
- Moved the experimental Azure Container Instances relay into a separate trial executable.

If you used `trialAci` in a saved host, remove that field. For off-network
trials, follow the [trial setup instructions](https://github.com/zetomatoz/remote-ahp/blob/vscode-v0.3.0/trial/README.md#testing-through-the-vs-code-extension)
to configure `remoteAhp.executable` in a separate VS Code profile.
Direct WebSocket connections and private Azure sessions can continue to use
the bundled bridge.
