# One sandbox per Copilot session

**Default to a fresh sandbox for every new task**, including two tasks in
the same repository. Keep each session's files, running processes, branch,
Agent Host credential or SSH host key and lifecycle independent. Choose the same named target again
to reconnect. Opening a second connection for an existing conversation
does not create another workload.

Use the same assignment file with [the default AHP client](connect.md#open-a-remote-agent-host).
Supply the host token separately. Several chats can share a named sandbox. The diagram shows SSH aliases
for the explicit fallback.

![Two sessions in the same project use different SSH aliases, sandbox hostnames and host keys.](agent-session.svg)

## Configure the assignment

The operator or a trusted launcher provisions one sandbox for each session,
configures its private ingress and registers the result in a single local
JSON file. The [named-session resolver](../aca_tunnel/sessions.py) checks
the entire file before connecting. The example below uses fictional values.

```json
{
  "fix": {
    "sandbox_id": "aaaaaaaa-1111-4111-8111-111111111111",
    "host": "aaaaaaaa-1111-4111-8111-111111111111--8080.env.eastus2.azurecontainerapps.io",
    "ip": "10.203.1.4"
  },
  "tests": {
    "sandbox_id": "bbbbbbbb-2222-4222-8222-222222222222",
    "host": "bbbbbbbb-2222-4222-8222-222222222222--8080.env.eastus2.azurecontainerapps.io",
    "ip": "10.203.1.4"
  }
}
```

- Use a session name of 1–63 lowercase letters, digits and hyphens,
  starting with a letter or digit. Use lowercase ingress hostnames
  without a trailing dot and an RFC 1918 IPv4 address. The resolver checks
  uniqueness across the file. DNS validation applies to the selected host.
- Use the actual sandbox UUID and the matching port hostname returned
  by its authorized ingress API. Never derive a hostname from this example.
  Verify public access is disabled, the endpoint is approved and each
  port enforces Entra authentication. For SSH, pin each server's host key.
- Each primary assignment needs a unique sandbox UUID and hostname.
  The endpoint IP can be shared. Keep the map outside the repository,
  writable only by its owner. Do not include keys or tokens.
- Use a different SSH alias for each conversation. In the [SSH example](connect.md#configure-ssh)
  use `--session fix` for the first and `--session tests` for the second.
  Both use the same `--sessions-file`. Each alias has its own pinned host key.
- Missing sessions, duplicate keys, conflicting assignments and mixed
  direct-target arguments fail without a connection. There is no implicit
  project-wide sandbox.

These are local routing checks. The CLI cannot identify a Copilot conversation
from a destination, verify a UUID-to-host mapping against Azure, or reserve a
sandbox across clients. Using the same alias for two conversations reuses
that assignment. Direct host/IP connections bypass the map.
Provisioning, cloud authorization, and cross-machine coordination belong
to the operator or launcher. Never reuse another session's sandbox when
quota or budget prevents a new allocation.

## Primary acceptance test

These steps exercise isolation using the SSH fallback. See the [AHP checks](../experiments/private-ingress/AHP.md) for the default transport.

1. Prepare two independent sandboxes using the same trusted base commit.
   Use different task branches, writable checkouts, scoped credentials
   and SSH keys. Do not share writable volumes. A common private endpoint
   may serve both. Account for concurrent compute costs.
2. From a privately routed workstation, select the two aliases in the
   [installed Agents window](https://code.visualstudio.com/docs/agents/run/remote-agent-sessions).
   Confirm each sandbox ID independently. Change a file, start a process,
   and run the .NET build in each sandbox. Verify neither task can observe
   the other's changes or processes. Test access denial with the other key.
3. Disconnect and reconnect one session. Its changes must persist. Suspend
   that sandbox, confirm the other still builds, then resume and recheck.
   Disconnecting alone must never trigger deletion of a sandbox or endpoint.
4. Preserve each task's commits separately and review the combined diff in
   an integration branch. Resolve conflicts, then build and test the merged
   solution. Retire a sandbox only after preserving needed work. Never
   remove a shared private endpoint while another session depends on it.

The [automated private trial](../experiments/private-ingress/SSH.md) uses
a restricted account, an empty group and dedicated endpoint teardown.
It is a single-run diagnostic. Do not use it as a concurrent session launcher.
The [two-sandbox trial](../experiments/private-ingress/PAIR.md) verified
named routing, simultaneous .NET builds, cross-key rejection, isolation of
test files and processes, and reconnects from ACI. See the [Mac trial](../experiments/private-ingress/MAC.md)
for the separate Agents test. Suspension, resume and automatic conversation
allocation remain unverified.

## Opt in to sharing

![Optional shared mode requires allow_sharing on fix and share_with on tests. Worktrees still share a security boundary.](sharing.svg)

Only share when both sessions can safely access the same files, credentials
and processes. Keep the primary entry's verified fields, set
`"allow_sharing": true` on it and **replace** the other entry with
`"tests": {"share_with": "fix"}`. Both settings are required. Sharing cannot
chain through another reference.

Use a different [Git worktree](https://git-scm.com/docs/git-worktree) for
each task, with separate build paths and ports. Worktrees separate edits
while retaining a common trust boundary. [Dev Container sessions](https://code.visualstudio.com/docs/agents/run/dev-containers)
do not offer **New Worktree**. Prepare the folders first, keep their Git
metadata accessible and verify each session opens the intended directory.
Suspend a shared sandbox only after all users of it are idle.
