// Operator-only. Compare successful guest calls with Foundry RequestResponse diagnostics.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

type Observation = {
    owner: string; label: 'alpha' | 'beta'; at: string; input: number; output: number;
    requestId?: string; apimRequestId?: string; correlationId?: string;
};
export type Diagnostic = { At: number | string; Label: string; RequestId: string; Input: number | string; Output: number | string };
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const account = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/[a-z0-9_.-]{1,90}\/providers\/Microsoft\.CognitiveServices\/accounts\/[a-z][a-z0-9-]{1,62}[a-z0-9]$/i;
// The operator and Azure clocks can differ by several minutes. A wide search
// window is safe for exact request IDs only. Never widen the inference fallback.
const searchMs = 5 * 60_000;
const windowMs = 60_000;
const validCount = (n: number) => Number.isSafeInteger(n) && n >= 0;
// Azure CLI's log-analytics extension stringifies every column, including missing values.
const numeric = (n: number | string) => /^\d+$/.test(String(n)) ? Number(n) : NaN;

function query(customerId: string, kql: string): Diagnostic[] {
    try {
        return JSON.parse(execFileSync('az', [
            'monitor', 'log-analytics', 'query', '--workspace', customerId,
            '--analytics-query', kql, '--only-show-errors', '--output', 'json'
        ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }));
    } catch {
        throw Error('Log Analytics query failed.');
    }
}

export function report(customerId: string, accountId: string, deployment: string, observations: Observation[], run = query) {
    const scope = account.exec(accountId);
    if (!guid.test(customerId) || !scope || !guid.test(scope[1]) || !/^[\w][\w.-]{0,63}$/.test(deployment) ||
        !Array.isArray(observations) || observations.length > 100) throw Error('Invalid query scope.');
    const owners = new Map<string,string>();
    const calls = observations.map(o => {
        const time = Date.parse(o.at);
        if (!guid.test(o.owner) || !['alpha','beta'].includes(o.label) || !Number.isFinite(time) ||
            !validCount(o.input) || !validCount(o.output)) throw Error('Invalid observation.');
        const owner = o.owner.toLowerCase();
        if (owners.has(o.label) && owners.get(o.label) !== owner) throw Error('Conflicting owner.');
        owners.set(o.label, owner);
        const ids = [o.requestId, o.apimRequestId, o.correlationId].filter((id): id is string => !!id).map(id => id.toLowerCase());
        return {label:o.label, input:o.input, output:o.output, time, ids};
    });
    if (new Set(owners.values()).size !== 2) throw Error('Expected two distinct owners.');
    const start = Math.min(...calls.map(c => c.time)) - searchMs;
    const end = Math.max(...calls.map(c => c.time)) + searchMs;
    if (end - start > 24 * 3600_000) throw Error('Expected one test run.');

    // Same projection as infra/attribution.kql. Collapse only identical correlated copies.
    // Keep every uncorrelated row separate so ambiguous matches cannot pass.
    const rows = run(customerId, `AzureDiagnostics
| where TimeGenerated between (datetime(${new Date(start).toISOString()}) .. datetime(${new Date(end).toISOString()}))
| where _ResourceId =~ '${accountId}' and Category == 'RequestResponse' and tostring(ResultSignature) == '200'
| extend p = parse_json(tostring(column_ifexists("properties_s", "{}")))
| extend Caller = tolower(tostring(p.callerObjectId))
| where tostring(p.modelDeploymentName) == '${deployment}' and Caller in ('${owners.get('alpha')}', '${owners.get('beta')}')
| project At = datetime_diff('millisecond', TimeGenerated, datetime(1970-01-01)),
          Label = iff(Caller == '${owners.get('alpha')}', 'alpha', 'beta'),
          RequestId = tolower(tostring(CorrelationId)), Input = tolong(p.promptTokens), Output = tolong(p.completionTokens)
| serialize RowNumber = row_number()
| extend Key = iff(isempty(RequestId), strcat('uncorrelated:', RowNumber), RequestId)
| summarize At = min(At) by Key, Label, RequestId, Input, Output
| project At, Label, RequestId, Input, Output`).map(r => ({
        At:numeric(r.At), Label:r.Label, RequestId:r.RequestId, Input:numeric(r.Input), Output:numeric(r.Output)
    }));

    const candidates = calls.map(c => {
        const exact = rows.filter(r => r.RequestId && c.ids.includes(r.RequestId));
        if (exact.length) return exact;
        // Never infer a match against a different correlation ID or use the expected owner to break a tie.
        return rows.filter(r => (!r.RequestId || !c.ids.length) && Math.abs(c.time - r.At) <= windowMs &&
            r.Input === c.input && r.Output === c.output);
    });
    const matches = calls.map((c, i) => {
        const [r] = candidates[i];
        const unique = candidates[i].length === 1 && candidates.filter(list => list.includes(r)).length === 1 &&
            (!r.RequestId || rows.filter(row => row.RequestId === r.RequestId).length === 1);
        const method = !r ? 'missing' : !unique ? 'ambiguous' : r.Label !== c.label ? 'owner-mismatch' :
            r.Input !== c.input || r.Output !== c.output ? 'usage-mismatch' :
            r.RequestId && c.ids.includes(r.RequestId) ? 'correlation' : 'time-and-usage';
        return {label:c.label, at:new Date(c.time).toISOString(), input:c.input, output:c.output, method};
    });
    // Only exact, one-to-one matches count towards the per-user proof.
    const totals = (['alpha','beta'] as const).map(label => {
        const verified = matches.filter(m => m.label === label && m.method === 'correlation');
        const input = verified.reduce((n,m) => n+m.input,0);
        const output = verified.reduce((n,m) => n+m.output,0);
        return {label, requests:verified.length, input, output, total:input+output};
    });
    return {verified:matches.every(m => m.method === 'correlation'), records:rows.length, totals, matches};
}

if (import.meta.main) {
    try {
        const [workspace, accountId, deployment, file] = process.argv.slice(2);
        const result = report(workspace, accountId, deployment, JSON.parse(readFileSync(file, 'utf8')));
        console.log(JSON.stringify(result, null, 2));
        if (!result.verified) process.exitCode = 2;
    } catch {
        console.error('Check Log Analytics access and inputs: node obo-report.mts <customerId> <accountId> <deployment> <observations.json>');
        process.exitCode = 1;
    }
}
