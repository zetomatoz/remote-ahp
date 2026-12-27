// Operator tool. Generate a Log Analytics query or workbook offline.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const resource = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/[a-z0-9_.-]{1,90}\/providers\/Microsoft\.CognitiveServices\/accounts\/[a-z][a-z0-9-]{1,62}[a-z0-9]$/i;

export interface UsageOptions {
    delegated?: boolean;
    users?: string[];
    deployment?: string;
}

function ownerMap(principals: unknown, users: string[]) {
    if (!principals || typeof principals !== 'object' || Array.isArray(principals) ||
        !Object.keys(principals).length) throw Error('Expected a nonempty owner map.');
    const owners: Record<string, string> = {};
    const known = new Set<string>();
    for (const [owner, principal] of Object.entries(principals)) {
        if (!guid.test(owner) || typeof principal !== 'string' || !guid.test(principal) ||
            Object.hasOwn(owners, principal.toLowerCase()) || known.has(owner.toLowerCase())) {
            throw Error('Expected a different managed identity principal for each owner.');
        }
        owners[principal.toLowerCase()] = owner.toLowerCase();
        known.add(owner.toLowerCase());
    }
    if (Object.keys(owners).some(id => known.has(id)) || users.some(id => !known.has(id))) {
        throw Error('Expected known owners distinct from every managed identity.');
    }
    // Avoid embedding unrelated identity mappings in a filtered workbook.
    return Object.fromEntries(Object.entries(owners).filter(([, owner]) => !users.length || users.includes(owner)));
}

export function usageQuery(account: string, principals: unknown, options: UsageOptions = {}) {
    const match = resource.exec(account);
    if (!match || !guid.test(match[1])) throw Error('Expected a Foundry account resource ID.');
    const { delegated = false, users = [], deployment } = options;
    if (typeof delegated !== 'boolean' || (delegated && principals !== undefined) ||
        (deployment !== undefined && (typeof deployment !== 'string' || !/^\w[\w.-]{0,63}$/.test(deployment))) ||
        !Array.isArray(users) || users.some(id => typeof id !== 'string' || !guid.test(id))) {
        throw Error('Invalid usage filters or conflicting identity sources.');
    }
    const selected = Array.from(new Set(users.map(id => id.toLowerCase())));
    const owners = delegated ? {} : ownerMap(principals, selected);
    return readFileSync(new URL('usage.kql', import.meta.url), 'utf8')
        .replace('<account-resource-id>', account)
        .replace("let deploymentFilter = '';", "let deploymentFilter = '" + (deployment ?? '') + "';")
        .replace('let delegated = false;', 'let delegated = ' + delegated + ';')
        .replace('dynamic({})', 'dynamic(' + JSON.stringify(owners) + ')')
        .replace('dynamic([])', 'dynamic(' + JSON.stringify(selected) + ')');
}

// Import the generated JSON in a restricted Azure Monitor workbook. Both views use the same attribution rules.
export function usageWorkbook(account: string, principals: unknown, workspace: string, options: UsageOptions = {}) {
    const match = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/[a-z0-9_.-]{1,90}\/providers\/Microsoft\.OperationalInsights\/workspaces\/[a-z0-9-]{4,63}$/i.exec(workspace);
    if (!match || !guid.test(match[1])) throw Error('Expected a Log Analytics workspace ID.');
    const detail = usageQuery(account, principals, options);
    const allCallers = options.delegated && !options.users?.length;
    const totals = detail + `
| summarize UsageRecords = sum(UsageRecords), CountedRequests = sum(CountedRequests),
            InputTokens = sum(InputTokens), OutputTokens = sum(OutputTokens),
            ConflictingRequests = sum(ConflictingRequests), IncompleteRecords = sum(IncompleteRecords),
            MissingCorrelation = sum(MissingCorrelation), FailedOrUnknownStatus = sum(FailedOrUnknownStatus),
            MissingOrUnmappedCaller = sum(MissingOrUnmappedCaller), MissingDeployment = sum(MissingDeployment)
    by DeveloperObjectId${allCallers ? ', Caller' : ''}
| extend TotalTokens = InputTokens + OutputTokens
| order by TotalTokens desc`;
    const scope = allCallers ? 'Reported caller IDs can include workload identities. Filter by verified developer IDs to see user totals.' :
        options.delegated ? 'Grouped by the selected Entra user identities. Other clients can use the same identities.' :
        'Allocated to the sandbox owner, including background calls.';
    function table(title: string, query: string) {
        return {
            type: 3, name: title,
            content: {
                version: 'KqlItem/1.0', title, query, queryType: 0, size: 0, visualization: 'table',
                timeContext: { durationMs: 86400000 }, resourceType: 'microsoft.operationalinsights/workspaces',
                crossComponentResources: [workspace], noDataMessage: 'Check request filters and RequestResponse export. Allow time for ingestion.'
            }
        };
    }
    return {
        version: 'Notebook/1.0', fallbackResourceIds: [workspace],
        items: [
            {type: 1, name: 'Scope', content: {json: '## Foundry token usage · last 24 hours\n' + scope +
                ' Only complete, successful, unambiguous requests with correlation IDs contribute to these estimates.'}},
            table(allCallers ? 'Tokens per reported caller' : 'Tokens per developer', totals),
            table(options.delegated ? 'Usage by caller and deployment' : 'Usage by managed identity and deployment', detail)
        ]
    };
}

if (import.meta.main) {
    try {
        const { positionals, values } = parseArgs({
            allowPositionals: true,
            options: {
                delegated: { type: 'boolean' },
                user: { type: 'string', multiple: true },
                deployment: { type: 'string' },
                workbook: { type: 'string' }
            }
        });
        if (positionals.length !== 1) throw Error();
        const options = { delegated: values.delegated, users: values.user, deployment: values.deployment };
        const principals = values.delegated ? undefined : JSON.parse(readFileSync(0, 'utf8'));
        process.stdout.write(values.workbook === undefined ? usageQuery(positionals[0], principals, options) :
            JSON.stringify(usageWorkbook(positionals[0], principals, values.workbook, options), null, 2) + '\n');
    } catch {
        console.error('Usage: node usage.mts <Foundry-account-resource-ID> [--delegated] [--user <object-ID>]... [--deployment <name>] [--workbook <workspace-resource-ID>]');
        console.error('Pipe foundation foundryPrincipals JSON on stdin for managed identities. Delegated reports require no map.');
        process.exitCode = 1;
    }
}
