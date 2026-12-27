// Both delegated users and managed identities use the same account-wide RequestResponse export.
// Reuse an existing export to this workspace. Identity and deployment filters run in usage.kql.
@description('Existing Foundry account in this resource group. Diagnostic settings cover every deployment.')
param foundryAccount string
@description('ARM resource ID of the restricted Log Analytics workspace for the AzureDiagnostics table.')
param logAnalyticsWorkspaceId string

resource account 'Microsoft.CognitiveServices/accounts@2025-06-01' existing = {
  name: foundryAccount
}

resource usage 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'remote-ahp-foundry-usage'
  scope: account
  properties: {
    workspaceId: logAnalyticsWorkspaceId
    logs: [
      {
        category: 'RequestResponse'
        enabled: true
      }
    ]
  }
}
