# Remote - AHP

**Remote development for coding agents.**

Connect an AHP client to a remote Agent Host over secure WebSockets.
Keep your editor local while code, tools and model access stay in your Azure environment.

![Two VS Code tasks connect to isolated workspaces over Private Link.](docs/workspaces.svg)

The first supported target is a private Azure Container Apps sandbox.
Microsoft Entra ID controls access to the private endpoint. A separate
credential selects the remote Agent Host. No SSH server or forwarding port
is required on the workstation network.

## Try the client

Start with the [desktop packages](docs/platforms.md) for macOS, Windows
or Linux. On a [Windows VDI](docs/platforms.md#windows-vdi), run the
bridge and VS Code inside the same desktop session.

With the .NET 10 SDK, run the offline test from this checkout.

```sh
dotnet run --project src/RemoteAHP -- --self-test
```

[Publish the client](docs/connect.md#native-build) and put it on your PATH.
Use an [Azure credential](docs/connect.md#azure-authentication) allowed by
the sandbox policy. Your platform team supplies the
[session map and Agent Host token](docs/connect.md#session-map).
Here, `fix` is the name of a workspace.

```sh
remote-ahp connect fix --vscode < "$HOME/.config/remote-ahp/fix.key"
```

Open the VS Code command it prints, select **Remote - AHP** and open
`/workspace`. Use a host with a configured model or follow the
[Foundry setup](docs/connect.md#foundry).

Other AHP clients can read the local WebSocket URL from a
[private endpoint file or pipe](docs/connect.md#other-ahp-clients).

```sh
remote-ahp connect fix --endpoint-file "$HOME/.config/remote-ahp/fix.local.json" < "$HOME/.config/remote-ahp/fix.key"
```

## Status

An earlier macOS arm64 NativeAOT build completed a real VS Code Agents turn
against private Microsoft Foundry. The desktop test used a temporary
Azure relay with a public management hop. [Offline checks](docs/validation.md#platform-checks)
passed on macOS, Linux and Windows, including both portable Windows packages.
Sign-in and direct private routing from a managed VDI still need validation.

## Roadmap

Keep `remote-ahp` a single native executable. A developer should be able to
change editors or model providers without changing how the workstation
connects to a sandbox.

### 1. Validate the modular client

The [client](src/RemoteAHP/) now builds from one .NET 10 project.
Session lookup, Azure Identity, WebSocket forwarding and editor setup are
separate modules. The default build ships as one executable.

```mermaid
flowchart TB
    CLI["remote-ahp connect"] --> Config["Session map"]
    CLI --> Local["Local endpoint"]
    CLI --> Bridge["AHP bridge"]
    Local --> File["Endpoint file or pipe"]
    Local --> Profile["VS Code profile"]
    Bridge --> Ingress["Private ingress"]
    CLI -.-> Registration["Optional Foundry registration"]
    Registration --> Ingress
    Ingress --> Auth["Access token provider"]
    Auth --> Azure["Azure Identity"]
```

Repeat the live desktop trial with the new credential provider. Verify both
a developer sign-in and a managed identity on a private network. Check that
a preconfigured host works without Foundry registration or a VS Code profile.
A future [OIDC integration](docs/architecture.md#other-identity-providers)
requires an endpoint that trusts the chosen issuer.

### 2. Make the Azure example reproducible

Move the [trial](trial/README.md) into `examples/dotnet-foundry/`. Keep
the optional Azure Container Instances relay and negative authentication
probes in the test harness. Build a versioned OCI image with the .NET SDK
and Agent Host so each sandbox starts from the same tools.

```mermaid
flowchart LR
    Client["AHP client"] -->|Loopback| Adapter["remote-ahp"]
    Adapter -->|WSS and Entra| Ingress["ACA private ingress"]
    Ingress --> Host["Agent Host"]
    Host --> Workspace[".NET workspace"]
    Host -->|Managed identity via ACA egress| Foundry["Private Foundry"]
```

This is the target private route. Verify it from a corporate workstation
without the public management hop. Automate setup, the approved
`AnonymousGet` test and cleanup. The test should fail with exit code 1
because it expects HTTP 401 and receives 200. The harness should pass
only after checking the result and confirming resource removal.

### 3. Validate isolation and release the client

- Run two tasks concurrently, swap their host credentials and verify that
  each host rejects the other task’s token. Test revocation with a socket open.
- Test [Windows sign-in](docs/platforms.md#windows-vdi) from a managed VDI
  and confirm that the connection reaches private ingress directly.
- Keep SSH over wstunnel as a proposed, separately installed compatibility
  tool. An AHP failure must never trigger an automatic switch to SSH.
- Validate a second AHP client and a second model provider against the same
  bridge before adding more integration points.

[Connect](docs/connect.md) · [Architecture](docs/architecture.md) ·
[Reproduce the Azure trial](trial/README.md) · [Results](docs/validation.md) · [MIT license](LICENSE)
