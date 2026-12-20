# Connect to a running sandbox

Ask your platform team for the sandbox ID, ingress hostname, private
endpoint IP, SSH username and verified SSH host key for each workspace.
The server must already accept your public key. To prepare the environment
yourself, start with the [platform guide](platform.md).

## Install the client

Use macOS or Linux with Python 3.10+, OpenSSH, Azure CLI and
[wstunnel 11.1.0](https://github.com/erebe/wstunnel/releases/tag/v11.1.0)
on your PATH. From the repository root, run

```sh
python3 -m venv .venv
.venv/bin/python -m pip install .
.venv/bin/aca-tunnel --help
```

Sign in to Azure CLI with the identity allowed at sandbox ingress.
Check that private DNS resolves the ingress hostname only to the
approved endpoint IP and that you can route to it on TCP 443.
The [proxy](transports.md) checks DNS before requesting an ingress token.

## Configure SSH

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
    ProxyCommand /absolute/path/to/aca-tunnel --session fix --sessions-file /absolute/path/to/sessions.json

Host aca-tests
    User acadev
    IdentityFile ~/.ssh/aca-tests
    IdentitiesOnly yes
    ForwardAgent no
    StrictHostKeyChecking yes
    ProxyCommand /absolute/path/to/aca-tunnel --session tests --sessions-file /absolute/path/to/sessions.json
```

## Open the workspace

Inspect the resolved configuration locally, then check the remote user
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
