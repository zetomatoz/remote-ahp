# ACA streaming exec and wstunnel

The inherited streaming exec path is the only implementation in this package.
The transport choice remains open. Neither option has been validated end to
end for this standalone package on the target network.

## Current path through ACA

```text
local binary streams → run_exec → AcaExec → authenticated WSS /exec/stream
    → sandbox raw PTY → bundled Python bridge → child process pipes
```

The [adapter](../aca_tunnel/providers/aca.py) asks the caller's credential
for a token scoped to `https://dynamicsessions.io/.default`. It connects to
the regional ACA management host with certificate verification and sends the
bearer token in the WebSocket upgrade header. This needs an authorized
sandbox session and an HTTPS path that permits long-lived WebSockets.
No sandbox ingress port is needed.

A single start message requests a terminal and runs `/bin/sh`. The shell
uses `stty raw -echo` and launches `python3 -u -c` with the encoded
[bridge](../aca_tunnel/bridge.py). The bridge starts the supplied command
through a shell with separate pipes. Only pass commands you trust. The
child gets ordinary bytes. When the child is `sshd -i`, SSH still runs
end to end inside the WebSocket and retains its own authentication.

The outer ACA JSON messages carry base64 data. The inner line-framed JSON
protocol encodes binary data again and distinguishes readiness, stdin EOF,
stdout, stderr and child exit status. The extra encoding costs bytes and CPU.
Base64 provides framing, while WSS provides transport encryption. The
adapter also depends on the preview API and the remote terminal behavior.

The upstream [CLI observations](https://github.com/zetomatoz/devsy-provider-aca-sandboxes/blob/672d85e596c71fb01b2a370347dddbda49e65d01/no-devsy/README.md#L31-L38)
cover `aca 1.0.0-preview.5`. Its one-shot `sandbox exec` help showed no
raw stdio mode. Interactive `sandbox shell` targets human terminal use.
The upstream team observed immediate stdin EOF without a PTY. These are
version-specific reasons to test any simpler path before adopting it.

## Alternative to evaluate

[wstunnel](https://github.com/erebe/wstunnel/tree/5824834c0227e7f911206e7614799eb61b8f0ebf)
supports WebSocket and HTTP/2 tunnels, including a
[stdio mapping](https://github.com/erebe/wstunnel/blob/5824834c0227e7f911206e7614799eb61b8f0ebf/README.md#L138) and an
[SSH ProxyCommand example](https://github.com/erebe/wstunnel/blob/5824834c0227e7f911206e7614799eb61b8f0ebf/README.md#L492). It needs a compatible peer.
An ACA exec endpoint speaks ACA's own protocol. Pointing the wstunnel
client at that endpoint would not provide a wstunnel server.

| Question | ACA streaming exec | wstunnel candidate |
| --- | --- | --- |
| Where is the connection made? | Client connects to the existing ACA API. | Choose a reachable server or an approved relay and a reverse connection from the sandbox. Validate routing and ingress or egress rules for that topology. |
| What needs to run? | Shell, `stty`, Python and the requested command. | Compatible tunnel software and a destination service. For SSH this may be an internal SSH listener. |
| Who authorizes access? | Caller supplies the Entra credential. ACA gates exec. | Define peer identity, TLS verification, destination restrictions and per-user authorization in addition to any SSH checks. |
| Which semantics are available? | Starts commands and carries EOF, separate stderr and exit status. | Carries a byte stream. SSH can supply command semantics. Generic remote execution would need another protocol. |
| What could change performance? | PTY setup, bridge startup, two layers of encoding and service limits. | Could avoid PTY and encoding overhead. Peer startup, relay hops and proxy compatibility need measurement. |

## Controlled comparison

1. Run the packaged adapter with an authorized test sandbox and existing
   credential. Confirm the intended sandbox, image prerequisites, network
   policy, certificate chain and ingress settings. Keep access settings unchanged.
2. Repeat the 1 MiB fixture, check SHA-256
   `fbbab289f7f94b25736c58be46a994c441fd02552cc6022352e3d86d2fab7c83`,
   verify EOF, stderr and exit 7. Exercise SSH, strict host verification,
   a login terminal, quiet sessions, interrupted connections and cleanup.
3. If an approved wstunnel topology is available, run the same SSH workload
   on both paths with the same image, route constraints and keepalive policy.
   Record where authorization is enforced and which extra processes are needed.
4. Compare startup latency, throughput, CPU, bytes transferred, timeouts,
   residual processes, reconnect behavior and operating cost. Evaluate raw
   command execution separately from SSH. Keep results and limitations with
   the exact versions tested before choosing a default.
