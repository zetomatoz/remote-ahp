// Subscription-wide early warnings. This budget never suspends resources.
targetScope = 'subscription'

@secure()
param email string
param budgetName string = 'remote-ahp-early-warning-50'
@minValue(1)
param monthlyLimit int = 50
@description('First day of this month. Reuse the same start when updating an existing budget.')
param startDate string = utcNow('yyyy-MM-01')

var notify = {
  enabled: true
  operator: 'GreaterThanOrEqualTo'
  contactEmails: [email]
  contactRoles: []
  contactGroups: []
}

resource budget 'Microsoft.Consumption/budgets@2024-08-01' = {
  name: budgetName
  properties: {
    category: 'Cost'
    amount: monthlyLimit
    timeGrain: 'Monthly'
    timePeriod: {
      startDate: '${startDate}T00:00:00Z'
    }
    notifications: {
      Actual20: union(notify, { threshold: 20, thresholdType: 'Actual' })
      Actual50: union(notify, { threshold: 50, thresholdType: 'Actual' })
      Actual80: union(notify, { threshold: 80, thresholdType: 'Actual' })
      Actual90: union(notify, { threshold: 90, thresholdType: 'Actual' })
      Forecast80: union(notify, { threshold: 80, thresholdType: 'Forecasted' })
    }
  }
}
