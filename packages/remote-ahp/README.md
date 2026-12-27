# Remote AHP for Node.js

The Node.js CLI and desktop VS Code extension use the same TypeScript bridge. This source package is private and can be installed from its local tarball.

## Try the CLI

Use Node.js 22 or later. From this directory run

```sh
npm ci --ignore-scripts
npm test
node dist/cli.js --help
node dist/cli.js connect wss://agents.example.org/ahp
```

For a named ACA workspace, configure the [session map](../../docs/connect.md#session-map) and supply the Agent Host key through stdin.

```sh
node dist/cli.js connect fix < "$HOME/.config/remote-ahp/fix.key"
```

The CLI defaults to a temporary VS Code profile and prints a launch command. Keep it running while connected. To integrate another client, use `--stdio` with a private pipe, or `--endpoint-file PATH` with a new file in a user-only directory. On Windows ensure the parent ACL is private. The result is one JSON object with a sensitive `url`. Connect over that loopback WebSocket. Stop the bridge when done. Normal shutdown removes the generated endpoint file or profile settings. Remove stale files after a crash.

| Target | Options |
| --- | --- |
| Direct URL | `--auth none` (default), `--auth token` or `--auth bearer`. Redirect the credential on stdin. No Azure or session map lookup. Plain WS is restricted to loopback. |
| ACA alias | Optional `--sessions-file PATH`, `--identity UUID` to select one user-assigned managed identity, and `--foundry-account NAME` on an empty or exactly matching host. Add `--foundry-deployment ID` to use a different deployment from `gpt-5-nano`. Embedded callers can supply `foundryModel` with the same `deployment` and optional display name and token limits. |

The CLI loads the JavaScript Azure Identity SDK only for an ACA upgrade. It uses DefaultAzureCredential unless a managed identity is specified. The VS Code extension supplies its own credential callbacks for Microsoft sign-in or explicitly selected Azure CLI authentication. Use `npm pack` to build a local tarball. Install that file in your application with `npm install /path/to/remote-ahp-core-0.5.0.tgz`. The installed executable is `remote-ahp`.

## Embed the library

```ts
import { connect, ingressScope, type Options } from '@remote-ahp/core';

export async function start(
    credential: NonNullable<Options['credential']>,
    acquire: (scope: string, signal: AbortSignal) => Promise<string>,
    signal: AbortSignal
) {
    return connect({ target: 'fix' }, {
        credential,
        accessToken: request => acquire(ingressScope, request),
        signal
    });
}
```

The credential callback receives the validated, frozen destination once. Resolve the host key against that destination. The access token callback runs after private DNS verification for each ACA upgrade. It must return a bearer for the fixed ingress audience. Never give either credential to the local AHP client. Hand it only `bridge.url` through a private channel.

When registering a model, the caller can supply `beforeTurn(signal)` to wait for a credential check before forwarding a new outbound `chat/turnStarted` action. The hook gets no message content. It runs separately from model registration and reconnect. Messages retain their order while it waits. A rejected check, cancellation or a 105-second deadline stops the affected connection without resending the prompt. Other clients can stay connected. Calls made autonomously by the remote agent do not pass through this hook.

A resolved `connect` promise indicates local readiness. Each admitted client opens its own upstream. Call `bridge.close()` and await `bridge.closed` on shutdown, or abort the supplied signal. The optional `log` callback receives only fixed event names. The core does not import VS Code or provision Azure resources. Clients that speak a different protocol need a separate adapter.
