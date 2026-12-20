# End-to-end test with private ACA and Microsoft Foundry

This is an opt-in, billable integration test. The controller runs on macOS or
Linux. The automated test uses an Azure Container Instance (ACI) on the
private network and a fresh ACA sandbox. No workstation route, SSH key,
SSH service, wstunnel installation, Dev Tunnel or GitHub sign-in is needed.

[Architecture](../../docs/ahp.md) · [Controller](ahp_trial.py) · [Assertions](ahp/client.py) · [Fixture](ahp/AccessTests.cs)

## Prerequisites

- Use the dedicated East US 2 `acawss` test foundation, with its original
  deployment outputs, probe subnet, `acawss-probe` identity and approved
  `acawss-pe` private endpoint. Confirm public access is disabled on both
  the Express environment and sandbox group. Never target production.
- Use a [private trial account](KEYLESS.md#reproduce-on-the-dedicated-test-foundation)
  from `foundry_trial.py`. Its account, network connection and managed
  identity share the same name. It needs private DNS, a `gpt-5-nano`
  deployment and the model access role. This run never creates new roles.
- Install Python 3.12, Azure CLI including Bicep, the standalone `aca` CLI
  (tested with 1.0.0-preview.5), and uv. Sign in as an operator allowed to
  manage test sandboxes, assign the existing ACI identity, join the probe
  subnet and manage temporary ACI groups and deployments. Review the VS Code
  Server license, compute charges, inference quota and ingress logging policy.
- On a new foundation follow [one-time setup](SSH.md#run-with-an-existing-resource-group)
  through `foundation.sh --deploy` only. Then set up the trial Foundry account.
  The foundation removes the hourly endpoint. Run `bash endpoint.sh on`
  from this directory only if the endpoint is absent. Record who created it.
  On an existing foundation, skip provisioning altogether.

## Run from the repository root

Use the intended subscription and **existing** resource names. Check that the
active Azure CLI subscription matches before proceeding.

```bash
export SUBSCRIPTION='<subscription UUID>'
export RG='<resource group>'
export FOUNDRY='<existing trial account name>'
export GROUP="$(az deployment group show --subscription "$SUBSCRIPTION" \
  -g "$RG" -n acawss-network --query properties.outputs.sandboxGroup.value -o tsv)"

uv run --no-project --python 3.12 --with . --with websockets==16.1.1 \
  python -Bu experiments/private-ingress/ahp_trial.py --run
```

The test sends the repository client and the pure Python files of the local
websockets distribution to ACI with the deployment. The VNet client doesn't
install packages from the Internet. Only code and non-secret coordinates
belong in that bundle. A fresh Agent Host credential is passed separately as
a secure Bicep parameter and secure container variable. Anyone able to exec
into that client or sandbox may be able to use the credential.

1. The launcher checks the active scope, dedicated Foundry tags, public
   access flags, and private endpoints. It creates a labelled sandbox with
   no listening ingress ports and default-deny egress.
2. It temporarily allows MCR, the VS Code download hosts and NuGet. It
   stages the pinned .NET image, [VS Code 1.151.0](stage-code.sh) and the
   fixture, then restores and builds the project as `acadev`. This bootstrap
   uses ACA file transfer and management commands. Test traffic uses WSS.
3. It applies the managed-identity Responses policy, verifies the private
   address for the exact Foundry service hostname and starts the host.
   [Ingress verification](ingress.py) binds the port to the probe principal
   and checks the returned policy and hostname.
4. ACI checks private DNS, TLS and three negative upgrades. It starts
   `python -m aca_tunnel` with a session map, a key file and `--foundry-account`,
   leaving the transport unspecified. A second local connection exercises
   the generated desktop profile, the actual adapter and the remote harness.
5. The test client accepts one matching Bash request with the `allow-once`
   option. It verifies the echoed approval, exit code, terminal output,
   completed turn, answer and at least two matching ACA egress decisions.

The fixture deliberately returns HTTP 200 from an anonymous request to
`/report`. Its xUnit assertion expects 401. The **test process exits 1**.
A successful **controller exits 0** after verification and cleanup. On the
validated run the relevant lines were

```text
PASS private DNS, Entra controls 401/401, missing host credential 403
PASS AHP 1.2.0 and private gpt-5-nano registration
PASS one approval, AnonymousGet expected 401 actual 200, exit 1 and agent reply
PASS Foundry Responses POSTs 2
```

The ingress 401s come from separate unauthenticated and invalid upgrades.
The missing host token yields 403 with valid Entra credentials. These
controls are unrelated to the test application's HTTP status codes.

A live model can propose different arguments on another run. The test fails
closed on an unexpected command, tool, approval or result. Inspect the
failure before retrying. A matching egress decision establishes routing.
To attribute tokens to a principal, compare the service's request and usage
records by correlation ID, as described in [the architecture](../../docs/architecture.md).

## Optional desktop trial

This optional Mac helper expects Azure CLI at `/opt/homebrew/bin/az`.
Only use this if policy permits the **public ACI management endpoint**.
The Mac reaches that endpoint over TLS. From the temporary ACI client the
same default adapter uses Entra and Private Link to ACA. This option uses
a management terminal for framed AHP messages. It never invokes OpenSSH.
For a workstation with private routing use [the direct client](../../docs/connect.md).

```bash
uv run --no-project --python 3.12 --with . --with websockets==16.1.1 \
  --with websocket-client --with certifi \
  python -Bu experiments/private-ingress/ahp_trial.py --run --desktop
```

Wait for the desktop relay probe to confirm model discovery. Run the printed
`code --agents` command in a second terminal. Keep this profile signed out.
Select **ACA Agent**, open `/workspace`, choose **Copilot**, **ACA private nano**
and manual permissions. Ask it to run `dotnet test --no-restore --filter AnonymousGet`
once and report the two status codes without editing files. Inspect the
command before selecting **Allow Once**. This interactive mode checks model
discovery automatically. It leaves the prompt, approval and result review
to the operator. Close the window before pressing Ctrl+C in the launcher.

## Cleanup and recovery

The launcher prints a random run ID. On normal completion, failure, SIGINT
or SIGTERM it checks the client tag, sandbox label and deployment run ID
before removal. Do not terminate the cleanup process. The overall run has
a 30-minute deadline and desktop mode allows about 18 minutes after the
probe. The sandbox manifest requests 15-minute idle suspension and one-hour
automatic deletion. ACI has no equivalent cleanup guarantee.

After interruption check only this run's objects. Use the same subscription,
group and region. Confirm the exact sandbox UUID and label, the client's
`acawssRun` tag, and the deployment's `runId` before removing any leftovers.

```bash
RUN='<12 hex digits printed at startup>'
aca -s "$SUBSCRIPTION" -g "$RG" --region eastus2 --sandbox-group "$GROUP" \
  sandbox list --selector "trial=$RUN-ahp" -o json
az container show -g "$RG" -n "acawss-pair-$RUN" --query tags.acawssRun
az deployment group show -g "$RG" -n "ahp-$RUN" --query properties.parameters.runId.value
```

Check the active subscription again before interpreting missing resources.
An empty list and missing client and deployment indicate cleanup. The
shared network, endpoint, sandbox group, identities, Foundry deployment,
billing and diagnostic retention stay with their owner. If you created an
endpoint solely for this test and have verified that nobody else uses it,
follow [the endpoint teardown procedure](SSH.md). Never delete a shared
resource group to clean up a test.
