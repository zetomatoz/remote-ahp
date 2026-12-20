# Connect to a running sandbox

Use **AHP** for the VS Code Agents window. Use **wstunnel** for an OpenSSH
client and a sandbox running the SSH service. Pick the matching server
when provisioning the workspace. Changing the client flag cannot convert
a running SSH server into an Agent Host.

## Install the client

Use macOS or Linux, Python 3.10+ and Azure CLI. From the repository root, run

```sh
python3 -m venv .venv
.venv/bin/python -m pip install .
.venv/bin/aca-tunnel --help
```

Sign in to Azure CLI with the identity allowed at sandbox ingress.
Check that private DNS resolves the ingress hostname only to the
approved endpoint IP and that you can route to it on TCP 443.
The [client](ahp.md) checks DNS before requesting an ingress token.

## Open a remote Agent Host

Obtain a [session map](sessions.md#configure-the-assignment) and a unique
Agent Host connection token from the operator. Store the token alone in
an owner-only regular file. The supported format is 16–1024 ASCII letters,
digits or `._~-` plus one optional trailing newline. Use a random 256-bit
token. Keep the file out of the checkout. The client rejects symlinks.

```sh
chmod 600 "$HOME/.config/aca/fix.key"
.venv/bin/aca-tunnel --session fix --sessions-file "$HOME/.config/aca/sessions.json" \
  --connection-token-file "$HOME/.config/aca/fix.key"
```

1. Keep the adapter running. Its command on stderr opens a fresh VS Code
   user-data directory with an isolated extension directory. Substitute
   `code-insiders` for `code` if needed. Use a signed-out profile for the trial.
2. Select **ACA Agent** in the Agents window, choose **Open Folder** and
   enter `/workspace`. Check the remote host and project before trusting it.
3. Choose the intended model and **Manual permissions**. Inspect each tool
   request. The client never approves desktop actions.
4. Close that window and press Ctrl+C to stop the adapter. Delete only that
   disposable profile when finished. It may hold chat history or local settings.

The default creates a unique profile under the system temporary directory.
To choose a path add `--profile-dir /new/path` with an existing parent.
Existing directories are refused. The local profile contains a random
loopback token, separate from the host token and the Entra bearer.
`--host FQDN --ip PRIVATE_IP` can replace both session options.

For a fresh trial host with the [keyless egress policy](ahp.md#model-access),
add `--foundry-account "$FOUNDRY"` to register the deployment named
`gpt-5-nano`. Leave it out for a host with its own model configuration.
The generic listener checks DNS and the local file at startup. It opens
the remote connection on demand. In Foundry mode registration must also
succeed before the listener starts.

## Configure SSH

**Migration for existing aliases.** Add `--transport wstunnel` to every
existing `aca-tunnel` ProxyCommand. Old invocations now require an AHP
credential and fail closed. AHP never switches to SSH after an error.

Install OpenSSH and [wstunnel 11.1.0](https://github.com/erebe/wstunnel/releases/tag/v11.1.0).
Use a [fallback workspace](platform.md) that accepts your public key.

Create a [session map](sessions.md#configure-the-assignment) outside the
repository. Use the names `fix` and `tests` for the two example workspaces.
Pin the verified server keys under the corresponding aliases in
`~/.ssh/known_hosts` before connecting.

Add these entries to `~/.ssh/config`. Replace the absolute paths with
the installed `.venv/bin/aca-tunnel` and your session map. Adjust the
identity files and username for your environment. The sample developer
container accepts `acadev`.

```sshconfig
Host aca-fix
    User acadev
    IdentityFile ~/.ssh/aca-fix
    IdentitiesOnly yes
    ForwardAgent no
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/aca-tunnel --transport wstunnel --session fix --sessions-file /absolute/path/to/sessions.json

Host aca-tests
    User acadev
    IdentityFile ~/.ssh/aca-tests
    IdentitiesOnly yes
    ForwardAgent no
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/aca-tunnel --transport wstunnel --session tests --sessions-file /absolute/path/to/sessions.json
```

## Open the workspace

For the SSH fallback, inspect the resolved configuration locally, then check the remote user
and workspace on each developer account.

```sh
ssh -G aca-fix
ssh aca-fix 'whoami && ls /workspace'
ssh aca-tests 'whoami && ls /workspace'
```

The sample should report `acadev` and list the project files. The
[restricted probe](../experiments/private-ingress/SSH.md) only accepts
fixed checks and cannot run these commands or start an editor.

In VS Code Agents, select the SSH environment for `aca-fix` and open
`/workspace`. Choose `aca-tests` in a second conversation. Reuse the
same alias to return to a task. Selecting an alias never creates a new
sandbox. See [session isolation and sharing](sessions.md) before reusing
one across conversations.

## If the connection fails

- **AHP** — check that the standalone host is running, that both ends
  have the same host token and that you opened the newly printed profile.
  Review the [two credential checks](ahp.md). If registration ends, inspect
  the model assignment and restart with a new profile. Avoid logging URLs.

- **Private endpoint verification** — check the DNS answer against
  the map and confirm the network route. There is no public fallback.
- **Entra authentication** — confirm the active Azure CLI identity and its
  access to the sandbox port. An Azure client can use `--identity` with a
  managed identity's client UUID.
- **SSH host key mismatch** — stop and verify the sandbox assignment and
  key with the operator. Keep strict host key checking enabled.
- **SSH works but the agent cannot start** — check the developer account,
  workspace permissions and outbound access for the Agent Host.
  See [how VS Code uses SSH](transports.md#the-vs-code-agents-window).
