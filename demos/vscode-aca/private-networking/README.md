# Private ACA and Foundry on a routed workstation

This variant creates a billable, disposable sandbox on an existing private East US 2 test foundation. The TypeScript extension connects over the workstation's **approved private route**. It never starts a relay. The [historical ACI trial](../../../docs/validation.md#live-private-aca-and-foundry-demo) used a different network path.

## Prerequisites

- Install the [desktop and operator dependencies](../#start-from-scratch). The operator needs read access to the foundation, permission to manage the disposable sandbox, its ingress and egress, and access to their Entra object ID. Arrange sandbox data access on the existing group ahead of time. This mode does not grant any roles.
- Use the existing `acawss-network` and `acawss-sandbox` deployments. The [operator](../src/azure.ts) checks the sandbox group, the private Express environment, approved `acawss-pe` and private addresses in `10.203.0.0/16`.
- Provide a private Foundry account with local key authentication disabled, approved private endpoint, working private DNS, a `gpt-5-nano` deployment and a user-assigned identity authorized for inference. The identity, account and customer VNet connection share one name. Both resources must have the `acaTaskDemo` tag set to that name.
- The editor must resolve the port hostname to the assigned private IP and reach TCP 443. Supply an approved VDI, VPN or routed network. The [infrastructure examples](../../../infra/) cover only part of the foundation.

## Run

Check the selected subscription with `az account show`. From the repository root in a POSIX shell, set the existing resource names.

```sh
export RG='<test resource group>'
export GROUP='<existing sandbox group>'
export FOUNDRY='<existing Foundry account>'
./demos/vscode-aca/run private
```

Follow [import and reconnect](../#import-and-reconnect). The launcher checks the private Foundry resolution inside the developer container before exposing the port. The client validates private ingress DNS on each new connection. Never switch a private map to public to work around a connectivity failure.

## Recovery

Use `./demos/vscode-aca/run down` in the original subscription. The private cleanup path deletes only the labelled sandbox after checking its ID where recorded. The sandbox group, network, role assignments, endpoints, identity and Foundry deployment remain in place.
