# aca-tunnel for .NET

A single C# file connects VS Code Agents to an existing private ACA Agent
Host. This experimental port uses Kestrel on loopback and ClientWebSocket
upstream. The self-test runs entirely on your machine.

## Try it

From the repository root with the .NET 10 SDK, run

```sh
dotnet run --file dotnet/aca-tunnel.cs -- --self-test
```

The first build restores the pinned 10.0.16 runtime. Review the runtime pin
when updating the SDK. To publish a native executable, install the
[Native AOT prerequisites](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/)
and build on the target operating system. For Apple Silicon, use

```sh
dotnet publish dotnet/aca-tunnel.cs -r osx-arm64 -o dist/osx-arm64
./dist/osx-arm64/aca-tunnel --self-test
```

The binary includes its runtime. Use separate native builds for each OS
and CPU. Only macOS arm64 has been tested locally.

## Connect

Prepare a [private Agent Host](../docs/ahp.md), an Azure CLI sign-in with
ingress access and a [session map](../docs/sessions.md) with only primary
entries. Use the three fields shown in that example. The client also accepts
`--host FQDN --ip PRIVATE_IPV4` in place of both session arguments.

Keep the host token in an owner-only file outside the repository.
The client reads one token from redirected standard input at startup.
Use a trusted, private temporary directory for the generated VS Code profile.
From a POSIX shell, run

```sh
./dist/osx-arm64/aca-tunnel --session fix --sessions-file "$HOME/.config/aca/sessions.json" \
  < "$HOME/.config/aca/fix.key"
```

Run the printed VS Code command, select **ACA Agent** and open
`/workspace`. Keep the adapter running. Restart it after rotating the host
token. Close the editor, press Ctrl+C and remove the disposable profile
when done. The profile can retain conversation data. Keep request URLs
out of logs because the upstream handshake carries the host token.

## Scope

The self-test checks session validation, rejection of an invalid local
token, profile settings and a fragmented JSON-RPC round trip through a
local WebSocket echo server. It does not exercise Azure, TLS, Microsoft
Entra or VS Code. The remote host must already have its model configured.
This version omits provisioning, Foundry model registration, managed
identity, shared assignments and the SSH fallback.
