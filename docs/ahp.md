# Private Agent Host architecture

The default path lets a developer drive an agent beside the checkout.
[Connect a workstation](connect.md) · [Run the Azure test](../experiments/private-ingress/AHP.md) · [SSH fallback](transports.md)

```mermaid
flowchart LR
    subgraph workstation [Privately routed workstation]
        VS[VS Code Agents] -->|Loopback WebSocket| A[aca-tunnel]
    end
    A -->|WSS 443 · Entra| PE[ACA private endpoint]
    subgraph sandbox [ACA sandbox]
        H[Standalone Agent Host] --> C[Copilot CLI]
        C --> T[.NET SDK and checkout]
        C --> E[ACA egress policy]
    end
    PE -->|Private HTTP port 8080| H
    E -->|HTTPS · managed identity| F[Foundry private endpoint]
```

## What the adapter does

The [CLI](../aca_tunnel/cli.py) accepts one named assignment or one explicit
hostname and IP. The [adapter](../aca_tunnel/providers/ahp.py) creates a
new profile and binds only to `127.0.0.1` on a kernel-assigned port. The
settings contain a random local connection token. No remote credential
is written into that profile. The adapter rejects missing or mismatched
tokens before it opens a desktop connection to Azure.

Each accepted client gets a fresh upstream socket. The adapter requires
a sandbox ingress FQDN and an exact private DNS match to the configured
RFC 1918 address. It pins the TCP connection to that IP, verifies the
certificate and SNI against the hostname, disables proxy discovery and
rejects HTTP redirects. The WebSocket upgrade carries an Entra bearer
and a separate Agent Host token in the request target. Treat request
targets, ingress access logs and Agent Host startup output as sensitive.
WSS terminates at ingress. The sandbox listener speaks HTTP.

The desktop and host negotiate their own AHP version. The adapter passes
JSON-RPC 2.0 text messages in both directions without changing request
IDs, actions or sequence numbers. The limit is 16 MiB per message. It
doesn't offer arbitrary TCP forwarding or accept binary streams. A socket
failure closes its peer. Reconnect opens a new connection and rechecks
DNS, the credential file and Entra access. The adapter never replays a
turn or silently changes transports.

## Identity boundaries

| Boundary | What grants access | What to verify |
| --- | --- | --- |
| Editor to adapter | Random local token | Keep the generated user-data directory private. The token expires with this listener. |
| Client to sandbox ingress | Azure CLI user or the selected managed identity, audience `https://auth.adcproxy.io` | Disable public access and configure an explicit tenant and object-ID allowlist. |
| Ingress to Agent Host | Unique host connection token | Scope and rotate it per sandbox. A shared ingress identity alone cannot separate two tasks. |
| Copilot to Foundry | Managed identity injected at sandbox egress | Match the intended account, HTTPS method and path. Foundry sees the workload principal. |
| Tool execution | Remote OS account and the host's permissions | Run unprivileged, isolate the checkout and constrain outbound access. |

AHP can expose file operations, shells and other host capabilities. The
adapter checks framing. The host must authorize each operation. A confirmation
dialog does not isolate a workspace. Review the [experimental VS Code
settings](https://code.visualstudio.com/docs/agents/reference/ai-settings)
before connecting a signed-in profile. The relay forwards application
messages, which may carry client credentials. Use only a trusted host.
An upgrade check alone gives no guarantee of mid-session revocation.

## Host lifecycle

A platform launcher prepares the workspace and starts the host in the
sandbox before the client connects. The test [setup](../experiments/private-ingress/ahp/setup.sh)
uses a pinned .NET 10 image and checksum-verified Linux VS Code archives.
The [entrypoint](../experiments/private-ingress/ahp/start.sh) runs as
`acadev` in `/workspace`. The Docker socket stays outside the child.

On a prepared, isolated host the equivalent foreground command is

```sh
code agent host --new-instance --foreground --host 0.0.0.0 --port 8080 \
  --connection-token-file "$HOME/host.key" --idle-timeout 1200
```

Bind this way only inside the isolated sandbox behind private, authenticated
ingress. Provision independent random secrets per task, distribute them
securely, and do not log the printed connection URL. The platform must
revoke access, export work and dispose of the sandbox. The workstation
client does not allocate or delete infrastructure.

## Model access

The optional [registration client](../aca_tunnel/agent_host.py) uses its
own AHP 1.2.0 connection. It expects a fresh host without existing model
sources. It registers a Copilot CLI Responses endpoint named **ACA private
nano**, using the `gpt-5-nano` deployment under the supplied Foundry account.
The connection owns the registration. It checks the negotiated model
periodically and stops the listener if the registration fails. Keep it
running while the desktop is connected.

An existing private deployment and identity grant are prerequisites.
The [test policy](../experiments/private-ingress/model.py) defaults to deny
after dependency installation. It removes `api-key` and replaces
`Authorization` only for `POST /openai/v1/responses` on the specific
account's `services.ai.azure.com` host. The egress identity needs the
Cognitive Services OpenAI User role on the account. Any process able
to use that sandbox route can consume inference. A deployment ID in
the request body is outside the URL filter.

## One test turn

```mermaid
sequenceDiagram
    participant D as Desktop or test client
    participant A as Adapter
    participant H as ACA Agent Host
    participant F as Private Foundry
    participant T as .NET process
    D->>A: Local upgrade with loopback token
    A->>H: WSS upgrade with Entra and host token
    H-->>A: 101 Switching Protocols
    Note over D,H: Adapter forwards AHP text messages in both directions
    D->>H: initialize, createSession and subscribe
    D->>H: chat/turnStarted
    H->>F: Responses request
    F-->>H: Tool request
    H-->>D: chat/toolCallReady with confirmation
    D->>H: chat/toolCallConfirmed, allow-once
    H->>T: dotnet test --no-restore --filter AnonymousGet
    T-->>H: Expected 401, actual 200, exit 1
    H-->>D: chat/toolCallComplete
    H->>F: Tool output
    F-->>H: Answer
    H-->>D: Response fragments and chat/turnComplete
```

The [AHP reference](https://microsoft.github.io/agent-host-protocol/guide/getting-started.html)
describes state subscriptions and actions. A successful shell tool can
return a failing process. The live test requires both the terminal exit
code and the failed assertion.

## Evidence and limits

The VNet-only experiment negotiated AHP 1.2.0. A separate native test
used a signed-out Insiders 1.152.0 Agents window with a Stable 1.151.0
host and negotiated AHP 1.0.0. The Mac lacked private routing, so that
test used an explicit public ACI management connection before the private
WebSocket. The helper presented the ACI identity to ACA. The new
[desktop mode](../experiments/private-ingress/AHP.md#optional-desktop-trial)
keeps that workaround out of the default CLI.

With the repository implementation, the automated VNet test completed a
turn with two allowed Responses POSTs and verified cleanup. A separate
desktop check verified the optional relay, model discovery and native
VS Code registration of the Copilot provider. It stopped before prompting.
The full native turn described below came from the earlier experiment.

In the desktop experiment, one approval covered one Bash invocation.
There were also two chat rename calls and two Foundry requests. All
three tool IDs matched a single Copilot session. Foundry recorded the
sandbox managed identity. The UI event reported `human_response` for a
click performed by automation. These signals alone do not identify a human.

Private workstation routing, crossed credentials between concurrent AHP
hosts, live revocation, and editor-managed Dev Container setup remain
separate acceptance tests. Use [SSH over wstunnel](transports.md) when
a workflow needs that service. Its host keys, SSH login and forwarding
rules are independent of the AHP connection.
