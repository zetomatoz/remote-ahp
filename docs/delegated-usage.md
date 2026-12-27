# Foundry usage by delegated user

With delegated inference, Foundry can record the developer’s Entra object ID in `callerObjectId`. The [report generator](../infra/enterprise/usage.mts) reads that ID directly. For the managed identity path, keep using the [foundation’s owner map](managed-foundry.md#report-token-usage-by-developer).

## Generate a report

Use a restricted Log Analytics workspace receiving Foundry `RequestResponse` diagnostics in `AzureDiagnostics`. Both paths use the [same export](../infra/enterprise/usage.bicep). It covers the entire account and can incur charges. Reuse an existing export if available.

Set `accountId` and `workspaceId` to the corresponding ARM resource IDs. Set `deployment` to the exact model deployment name and `alexOid` and `boOid` to verified user object IDs in the Foundry tenant. Run from the repository root with Node 24.

```sh
umask 077
mkdir -p tests/results
node infra/enterprise/usage.mts "$accountId" --delegated \
  --deployment "$deployment" --user "$alexOid" --user "$boOid" \
  > tests/results/delegated-usage.kql
```

Run the generated query in **Azure Monitor → Logs** for the last 24 hours. For a workbook, add `--workbook "$workspaceId"` to the same command and redirect to a JSON file. Import the JSON in **Workbooks → New → Advanced Editor**. Protect both artifacts because they contain identity information.

- Repeat `--user` for each developer. Without this filter, the report groups by caller ID and labels callers **Unverified caller** because other workloads can use the account.
- Omit `--deployment` to review all deployments. An unfiltered run also exposes records missing the fields used for filtering. The identity and deployment filters apply to both reporting modes.

## Interpret the numbers

Only successful HTTP 200 requests with a caller, deployment, correlation ID and both token counts contribute to totals. Identical copies count once. Conflicting versions of a correlation are excluded even if only one version matches the selected users or deployment. Compare `CountedRequests` with `UsageRecords` and review the conflict, missing field and status counters. These counters can overlap.

**These are usage estimates.** Other clients using the same developer identity and deployment can contribute to the totals. Background agent calls count too. Use a dedicated deployment for clearer separation and reconcile against account totals before allocating costs.
