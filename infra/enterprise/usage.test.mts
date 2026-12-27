import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { usageQuery, usageWorkbook } from './usage.mts';

const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const principal = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const account = '/subscriptions/' + owner + '/resourceGroups/rg-ai/providers/Microsoft.CognitiveServices/accounts/teamai';
const workspace = '/subscriptions/' + owner + '/resourceGroups/rg-ai/providers/Microsoft.OperationalInsights/workspaces/monitor';

test('logs are scoped to the account and joined from caller principal back to developer', () => {
    const query = usageQuery(account, {[owner]:principal.toUpperCase(),[other]:'dddddddd-dddd-4ddd-8ddd-dddddddddddd'});
    assert.ok(query.includes(`let account = '${account}'`));
    assert.ok(query.includes(`"${principal}":"${owner}"`));
    for (const term of ['_ResourceId =~ account', "Category == 'RequestResponse'", 'p.callerObjectId',
        'p.promptTokens', 'p.completionTokens', 'developers[Caller]', 'Unmapped caller', 'No caller reported',
        'IncompleteRecords', 'MissingCorrelation', 'InputTokens + OutputTokens']) assert.ok(query.includes(term), term);
    assert.match(query, /let delegated = false;/);
});

test('workbook uses the same account, workspace and attribution rules for owner totals and deployment details', () => {
    const map = {[owner]:principal};
    const book = usageWorkbook(account, map, workspace);
    assert.deepEqual(book.fallbackResourceIds, [workspace]);
    const tables = book.items.map(item => item.content).filter(item => 'query' in item);
    assert.equal(tables.length, 2);
    for (const table of tables) {
        assert.deepEqual(table.crossComponentResources, [workspace]);
        assert.ok(table.query.startsWith(usageQuery(account, map)));
    }
    assert.match(tables[0].query, /sum\(IncompleteRecords\)[\s\S]*by DeveloperObjectId\n/);
    assert.equal(tables[1].query, usageQuery(account, map));
    assert.throws(() => usageWorkbook(account, map, account));
    assert.throws(() => usageWorkbook(account, map, workspace + '/bad'));
    assert.throws(() => usageWorkbook(account, {}, workspace));
});

test('the report refuses ambiguous ownership, invalid output and query injection', () => {
    for (const input of [null, {}, [], {[owner]:owner}, {[owner]:principal,[other]:principal.toUpperCase()},
        {[owner]:principal,[owner.toUpperCase()]:other}, {[owner]:principal,[principal]:other},
        {[owner]:'email@example.org'}, {"invalid' | take 1":principal}]) assert.throws(() => usageQuery(account, input));
    assert.throws(() => usageQuery(account + "';print 1", {[owner]:principal}));
});

test('filters use owner IDs in either mode and exclude unrelated mappings from the artifact', () => {
    const options = { users: [owner.toUpperCase(), owner], deployment: 'demo-gpt.5' };
    const extra = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const map = { [owner]: principal, [other]: extra };
    const query = usageQuery(account, map, options);
    assert.ok(query.includes('let selectedUsers = dynamic(["' + owner + '"]);'));
    assert.ok(query.includes('"' + principal + '":"' + owner + '"'));
    assert.ok(!query.includes(other) && !query.includes(extra));
    const delegated = usageQuery(account, undefined, { ...options, delegated: true });
    assert.ok(delegated.includes('let delegated = true;'));
    assert.ok(delegated.includes("let deploymentFilter = 'demo-gpt.5';"));
    assert.ok(delegated.includes('Owner = iff(delegated, Caller, tostring(developers[Caller]))'));
    assert.ok(!delegated.includes(principal));
    assert.throws(() => usageQuery(account, map, { users: [extra] }));
    assert.throws(() => usageQuery(account, map, { delegated: true }));
    for (const invalid of ['', '*', "x';print 1", 'name/other', 'x'.repeat(65)]) {
        assert.throws(() => usageQuery(account, undefined, { delegated: true, deployment: invalid }));
        assert.throws(() => usageQuery(account, undefined, { delegated: true, users: [invalid] }));
    }
});

test('filters cannot hide a conflicting diagnostic or count incomplete, failed or uncorrelated records', () => {
    const query = usageQuery(account, undefined, { delegated: true, users: [owner], deployment: 'test' });
    assert.match(query, /distinct Request, Correlation, Status, Caller, Deployment, Input, Output/);
    assert.match(query, /Deployment == deploymentFilter[\s\S]*Owner in \(selectedUsers\)/);
    assert.match(query, /Versions = count\(\), SelectedVersions = countif\(Selected\)[\s\S]*by Request, Correlation\n\| where SelectedVersions > 0/);
    assert.match(query, /Counted = Versions == 1 and isnotempty\(Correlation\) and Incomplete == 0\s+and BadStatus == 0 and MissingOwner == 0 and MissingModel == 0/);
    assert.match(query, /countif\(Status != '200'\)/);
    assert.match(query, /sumif\(Input, Counted\), OutputTokens = sumif\(Output, Counted\)/);
    assert.doesNotMatch(query, /arg_max|\| where Selected\b/);
    assert.match(query, /case\(Versions > 1, 'Conflicting diagnostics'/);
    assert.match(query, /Caller = iff\(Versions > 1, '', Caller\), Deployment = iff\(Versions > 1, '', Deployment\)/);
});

test('delegated workbook distinguishes an inventory of callers from known developers', () => {
    for (const users of [[], [owner, other]]) {
        const options = { delegated: true, users };
        const book = usageWorkbook(account, undefined, workspace, options);
        const tables = book.items.map(item => item.content).filter(item => 'query' in item);
        assert.equal(tables.length, 2);
        assert.equal(tables[1].query, usageQuery(account, undefined, options));
        assert.equal(tables[0].title, users.length ? 'Tokens per developer' : 'Tokens per reported caller');
        assert.ok(tables[0].query.includes(users.length ? 'by DeveloperObjectId\n' : 'by DeveloperObjectId, Caller\n'));
        assert.ok(tables[0].query.includes('Unverified caller'));
        for (const metric of ['ConflictingRequests', 'CountedRequests', 'FailedOrUnknownStatus',
            'MissingCorrelation', 'IncompleteRecords', 'MissingOrUnmappedCaller', 'MissingDeployment']) {
            assert.ok(tables[0].query.includes(metric + ' = sum(' + metric + ')'));
        }
    }
});

test('CLI accepts delegated users without stdin, preserves the map pipeline and rejects invalid filters', () => {
    const script = fileURLToPath(new URL('usage.mts', import.meta.url));
    const run = (args: string[], input = '') => spawnSync(process.execPath, [script, account, ...args], { encoding: 'utf8', input });
    const filters = ['--delegated', '--user', owner, '--user', other, '--deployment', 'demo'];
    const options = { delegated: true, users: [owner, other], deployment: 'demo' };
    const delegated = run(filters);
    assert.equal(delegated.status, 0, delegated.stderr);
    assert.equal(delegated.stdout, usageQuery(account, undefined, options));
    assert.deepEqual(JSON.parse(run([...filters, '--workbook', workspace]).stdout), usageWorkbook(account, undefined, workspace, options));
    assert.equal(run([], JSON.stringify({ [owner]: principal })).stdout, usageQuery(account, { [owner]: principal }));
    for (const args of [[], ['--delegated', '--user', 'oops'], ['--delegated', '--deployment'], ['--no-map']]) {
        const result = run(args);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
    }
});
