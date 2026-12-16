# Two isolated sessions through one private endpoint

![The temporary workstation route has a public first hop. The test below runs inside the green area only.](../../docs/mac-to-aca.svg)

The **green** part runs from a temporary Azure Container Instance in the test VNet to two independent ACA Sandboxes. It uses the named `aca-tunnel` client over wstunnel. The separate [Mac trial](MAC.md) adds the **orange** part, which carries encrypted SSH from a Mac over a public Azure management service. This trial does not connect VS Code, open a workstation route, use a public relay, or run a model.

## Observed on December 15, 2026 in East US 2

Two separate sandbox IDs and private ingress names resolved through one approved
endpoint. Both started at sample commit `a9becadf`. The ACI client saw four HTTP
401 responses for the missing and invalid upgrades. Each SSH server refused the
other client key. The two non-root sessions built and ran the sample in parallel,
then reconnected to distinct hostnames, each with its own marker file and live
process. The runner verified removal of the client, both assignments and the
endpoint. These were shell sessions. See the [Mac trial](MAC.md) for Agents.

## Run the private part

Use the existing standalone [private foundation](SSH.md#run-with-an-existing-resource-group), Azure CLI, Bicep, ACA CLI, Python 3.10+, curl, and a currently authenticated operator. Reserve the whole dedicated test sandbox group, client identity and endpoint for the run. Never use this with another consumer or in a shared sandbox group. The resource group itself can contain unrelated resources. The operator needs the previously documented permissions for the test resources.

```sh
cd experiments/private-ingress
export SUBSCRIPTION="$(az account show --query id -o tsv)"
export RG='<existing resource group with the acawss deployment>'
python3 -B -u pair_trial.py --run
```

- The operator restores the private endpoint with [endpoint.bicep](endpoint.bicep) and starts one sandbox each for `fix` and `tests`. A separate checkout, host key, branch and developer container belong to each. Both start from the same sample commit. This is SSH into running containers, independent of VS Code-managed container creation.
- Each sandbox has one authenticated HTTPS port. The operator checks the private environment, group, endpoint and Entra policy against the probe identity before starting a service. The existing restricted test user does not receive shell access over SSH. A separate unprivileged developer account can run arbitrary commands and connect to loopback TCP ports inside its own container. No Docker socket, agent forwarding, password or public SSH is used. Bootstrap allows limited image and package downloads before returning sandbox egress to deny.
- [The private client](pair-client.bicep) receives a fixed set of Python sources and public connection details. It generates two key pairs. Only the public halves leave the client. The client verifies DNS, the private address, TLS and SSH host keys, tests missing and invalid bearer tokens, rejects crossed keys, builds the sample concurrently and checks that a file and a process in one session are absent from the other after reconnect.
- Each client uses the same managed identity at the Azure gate. Separate SSH keys enforce the per-session assignments. These checks do not establish distinct Entra identities or automatic mapping of VS Code conversation IDs. The Azure operator still has administrative access. Management APIs and software downloads can use public services outside the private SSH data path.

## Cost and teardown

At East US 2 list prices the 1-vCPU, 1-GB [Linux client](https://azure.microsoft.com/en-us/pricing/details/container-instances/) costs about $0.045 per hour. Two active [sandboxes](https://sandboxes.azure.com/docs/sandboxes/cost) with 2 vCPU and 4 GiB each add $0.432 per hour. [ACA endpoint infrastructure](https://learn.microsoft.com/en-us/azure/container-apps/private-endpoints-with-dns#billing) and [Private Link](https://azure.microsoft.com/en-us/pricing/details/private-link/) together add about $0.11 per hour. Budget about $0.59 for an hour before storage, DNS, transfers, minimum billing periods, taxes or credits. Verify against the [Azure rates](https://prices.azure.com/api/retail/prices?%24filter=armRegionName%20eq%20%27eastus2%27%20and%20%28serviceName%20eq%20%27Azure%20Container%20Apps%27%20or%20serviceName%20eq%20%27Container%20Instances%27%29). An idle endpoint left in place for 730 hours alone would cost about $80.30.

The runner starts a 30-minute local alarm and attempts cleanup on exit. Keep it running through teardown. A killed process, connectivity failure or expired Azure session can leave billable resources. Alerts cannot cap spending. On interruption, verify ownership with the printed run ID before removing only those objects.

1. Check the tag `acawssRun` on `acawss-pair-<run>` and delete that client if still present.
2. Check the sandbox labels `trial=<run>-fix` and `trial=<run>-tests`. Delete only the matching sandboxes by ID.
3. Check the tag on `acawss-pe`, confirm there are no other consumers, then run `ACAWSS_RUN=<run> bash endpoint.sh off` with the same RG and subscription. Verify the endpoint, client and both sandboxes are absent. Keep the shared resource group, DNS zone, VNet, private sandbox group, environment and budget.
