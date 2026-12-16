# Mac trial with a temporary Azure client

**This is an opt-in public first hop.** The Mac reaches a temporary Azure Container Instance (ACI) using Azure Resource Manager authorization and an [ACI exec WebSocket](https://learn.microsoft.com/en-us/rest/api/container-instances/containers/execute-command). That service is publicly addressed. It can require [outbound TCP 19390](https://learn.microsoft.com/en-us/troubleshoot/azure/azure-container-instances/connectivity/web-socket-is-closed-or-could-not-be-opened). It is outside the private endpoint. Do not use this variant if policy forbids that connection.

![An encrypted public connection to ACI precedes the authenticated private endpoint connection into two sandboxes.](../../docs/mac-to-aca.svg)

The Mac runs SSH. The temporary client runs the named wstunnel adapter and reaches the sandbox's HTTPS port over Private Link. Each side checks its own TLS connection. SSH connects the Mac to the developer account in its assigned child with pinned host keys. The sandbox sees the ACI managed identity at the Entra gate. The Mac user's identity authorizes ACI access. Operators with ACI exec rights can execute other commands and use the identity inside ACI. Keep the test identity narrowly scoped. Neither sandbox has a public listener. There is no VPN, peering or Microsoft Dev Tunnel.

## Observed on December 15, 2026 in East US 2

**Pass for two manually assigned Copilot sessions in the desktop Agents
window.** VS Code 1.151.0 on macOS opened the SSH environments in this
trial. Each was a different Linux x64 developer container with two vCPUs
and 4 GiB in a different ACA sandbox. Both checkouts started at the same
fixture commit `a9becadf`. The desktop ran Copilot Fusion with manual command
approval. Both sessions remained listed together as **Completed**. We
submitted their prompts in sequence. We did not time simultaneous model calls.

| Check | Fix session | Tests session |
| --- | --- | --- |
| Selected branch in `/workspace` | `fix` | `tests` |
| Agent action | Ran checks and wrote `fix-proof.txt` | Ran checks and wrote `tests-proof.txt` |
| Independent SSH read after the turn | Own hostname and branch only | Own hostname and branch only |
| Other proof file and unrelated changes | Absent | Absent |
| .NET SDK 10.0.404 | Build passed, no warnings or errors | Build passed, no warnings or errors |

The two hostnames differed. Each fresh SSH connection verified the non-root
account, branch, container marker, absence of the Docker socket and exact
Git status. We excluded unique infrastructure identifiers, credentials and
machine logs from this record. The sample accepted only the correct bearer
on loopback (401 missing, 401 wrong, 200 correct). Separately, each private
ingress rejected WebSocket upgrades with missing or invalid Entra tokens
before a valid session was allowed. See the [private pair results](PAIR.md)
for the crossed-key and process checks.

**What changed during testing**

- Direct private DNS and routing from this Mac were unavailable. The Mac
  used ACI exec for transport to the client only. The client ran the named
  wstunnel adapter from source. No ACA Exec adapter or Dev Tunnel carried
  the session. Azure management calls still prepared and inspected the hosts.
- A connected Agent Host could browse files with outbound access denied,
  but Copilot could not fetch managed settings at `api.github.com/copilot_internal/user`.
  The first attempt produced a terminal marker on one host and a Copilot
  response on the other. That was a partial result. On the clean retry,
  allowing the API hosts and installing the sandbox CA **before** starting
  the Agent Hosts allowed both model-backed turns to finish. We did not
  isolate the effects of trust caching, egress propagation and process restart.
- Early raw downloads produced an SSH integrity error. Numbered blocks in
  the ACI-to-Mac direction passed 128 KiB, while a 512 KiB round trip timed
  out and VS Code had to reconnect during folder selection. Pacing both
  directions then passed a fresh 524,288-byte random round trip byte for byte.
  The [proxy](mac_proxy.py) checks sequence, size and encoding for each
  return block. SSH still verifies integrity. These are interactive trials,
  with no sustained throughput or availability guarantee.
- Teardown was verified after the final trial. The test group had no
  sandboxes, temporary client or private endpoint. Public access remained
  disabled. The SSH configuration matched its pretrial fingerprint, the
  private key directory was gone and the temporary SSH connections were
  removed from VS Code. The shared foundation and budget remain. VS Code
  can retain workspace trust decisions and local history for retired aliases.

## Reproduce

Use the [private pair prerequisites and cost controls](PAIR.md) and a Mac with the exact stable VS Code commit in [stage-code.sh](stage-code.sh), Azure CLI and isolated Python 3.12 with `websocket-client` and `certifi`. This proof uses the East US 2 ACI WebSocket service and the existing `acawss` foundation. Review the Microsoft downloads and update both SHA-256 pins for different editor builds. Public setup traffic includes Azure APIs and Microsoft downloads. The developer container has no Docker socket or forwarded SSH agent. The group remains private throughout.

The tested Mac uses the Homebrew Azure CLI at `/opt/homebrew/bin/az` and
a Python path without spaces. The proxy uses direct connections to Azure,
with no proxy discovery or custom CA overrides. Do not run this on a network
that requires an inspection proxy. The trust store change described below
is confined to the two disposable Linux containers. On the Mac, ensure
`python3 -IB -c "import certifi, websocket"` succeeds and the SSH config is
a regular user-owned file.

1. With explicit approval for a public management hop, run `python3 -Bu mac_trial.py --temporary-mac-test` from this directory with the same `RG` and `SUBSCRIPTION` as the pair test. Keep this process open through cleanup.
2. The launcher checks out two sample branches, installs the matching Linux CLI and server into the disposable developer homes and returns sandbox egress to default deny. It creates a temporary directory below `~/.ssh` and prepends a single `Include` to the existing SSH config while the trial runs. No client private keys leave the Mac. Host pins and the session-specific client keys are distinct.

   For a model-backed run add `--copilot` **at launch**. This opt-in adds
   outbound rules for `api.github.com`, `api.githubcopilot.com` and the
   individual, business and enterprise variants of the Copilot API. Each
   disposable child installs the verified copy of the sandbox inspection CA
   in its own trust store before either Agent Host starts. The launcher
   requires an HTTP 401 from an unauthenticated HTTPS request to the GitHub
   policy endpoint. This is separate from the sandbox ingress checks.
   These are public destinations. Standard VS Code sign-in supplies Copilot
   authentication. Verify inspection and the [GitHub allowlist](https://docs.github.com/en/copilot/reference/copilot-allowlist-reference)
   with the tenant owner before reuse. This option leaves all other sandbox
   outbound traffic denied. No inbound policy changes are needed.
3. Check both printed aliases using `ssh -G <alias>` and `ssh -T <alias> 'cd /workspace && git branch --show-current && bash scripts/check.sh local'`. Reject any missing or unexpected host key. Each alias must match its own branch.
4. In the [VS Code Agents window](https://code.visualstudio.com/docs/agents/run/remote-agent-sessions#_connect-via-ssh), start a new session, choose the SSH environment and select the first alias and `/workspace`. Repeat with the second alias in another session. Test a remote command in each terminal, then a model-backed edit only if authorized. Distinguish host attachment, remote terminal access and a real model response. Do not use another host if a connection fails.

   Select the assigned SSH host before sending a Copilot prompt. Use manual
   permissions. For each branch ask the agent to run `hostname`,
   `git branch --show-current` and `bash scripts/check.sh local`, and to
   write the hostname and branch to `/workspace/<branch>-proof.txt` only
   if the assigned branch matches and the checks pass. Verify the contents
   over a fresh SSH connection and require the other file to be absent.
5. To finish, create an empty file named `stop` in the printed SSH directory. Normal exit removes the temporary Include, keys, ACI, both labelled sandboxes and the tagged endpoint. The launcher waits at most 20 minutes after setup and has a 30-minute local alarm. Cleanup is best effort. For interrupted runs follow [cost and teardown](PAIR.md#cost-and-teardown), remove only the trial's exact Include and directory and verify the original SSH config. Aliases may remain in the editor's recent history until removed.

A successful trial attaches to a manually prepared .NET child. It does not demonstrate automatic sandbox allocation by Copilot, a VS Code-managed Dev Container, or a continuously private network path from the Mac.

## Local verification

Run the [repository checks](../../README.md#local-checks). In this Mac
trial the 16 private-ingress unit tests and Ruff passed. The main suite
passed 114 tests and failed the two OpenSSH integration tests in
`tests/test_transport_integration.py`. Both failures reproduced against
unmodified commit `bda1d80`. Apple's `sshd -i` accepted the fixture key
but failed to create its BSM audit session for an unknown peer. The
binary stream and inner-terminal checks therefore remain unverified on
this macOS build. The live Linux SSH server in the ACA developer container
uses a different setup. We kept the failing tests enabled.
