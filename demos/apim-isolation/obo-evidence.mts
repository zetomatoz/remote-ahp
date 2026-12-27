// Operator only. Read the restricted evidence container using the signed-in developer.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { guid, tag, tenant } from './lab.mts';
import { verifyTiming } from './obo-timing.mts';
import { report } from './obo-report.mts';

const dir = 'tests/results/obo-' + tag + '/';
const file = (name: string) => readFileSync(dir + name,'utf8').trim();
const {sub,account,modelsrg} = process.env;
assert(tenant === process.env.tenant && sub && guid.test(sub));
const labels = new Map(['alpha','beta'].map(label => [JSON.parse(file('guest-' + label + '.json')).id,label]));
assert(labels.size === 2 && [...labels.keys()].every(id => guid.test(id)));

async function readTimings() {
    const token = execFileSync('az',['account','get-access-token','--subscription',sub!,
        '--resource','https://storage.azure.com/','--query','accessToken','-o','tsv'],
        {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:45000}).trim();
    let now = 0;
    async function get(path: string) {
        const r = await fetch('https://ahpobo' + tag + '.blob.core.windows.net/evidence' + path, {
            headers:{Authorization:'Bearer ' + token, 'x-ms-version':'2023-11-03', 'x-ms-date':new Date().toUTCString()},
            redirect:'error', signal:AbortSignal.timeout(18_000)
        });
        assert(r.ok,'Storage HTTP ' + r.status);
        now = Date.parse(r.headers.get('Date') ?? '') / 1000;
        assert(Number.isSafeInteger(now));
        return r.text();
    }
    const listing = await get('?restype=container&comp=list');
    const blobs = [...listing.matchAll(/<Name>(\d+)-([a-f0-9-]{36})\.json<\/Name>/g)];
    assert(blobs.length <= 50 && blobs.length === (listing.match(/<Name>/g) ?? []).length &&
        !/<NextMarker>[^<]+/.test(listing));
    const records = await Promise.all(blobs.map(async ([,time,id]) => {
        assert(guid.test(id));
        const {sandbox,serverTime,assertionIat,assertionExp,expiresIn,extExpiresIn} =
            JSON.parse(await get('/' + time + '-' + id + '.json'));
        assert(labels.has(sandbox) && serverTime === Number(time));
        return {label:labels.get(sandbox),serverTime,assertionIat,assertionExp,expiresIn,extExpiresIn,
            after:Math.max(assertionExp,serverTime + expiresIn)};
    }));
    const timing = verifyTiming(records);
    writeFileSync(dir + 'timings.json',JSON.stringify(records,null,2) + '\n',{mode:0o600});
    return {now,records,timing};
}

const [mode] = process.argv.slice(2);
if (mode === 'usage') {
    assert(modelsrg && account);
    const resource = '/subscriptions/' + sub + '/resourceGroups/' + modelsrg +
        '/providers/Microsoft.CognitiveServices/accounts/' + account;
    const observations = file('calls.jsonl').split('\n').map(line => JSON.parse(line))
        .filter(row => row.status === 200);
    const usage = report(file('customer'),resource,'gpt-5-nano',observations);
    writeFileSync(dir + 'usage.json',JSON.stringify(usage,null,2) + '\n',{mode:0o600});
    console.log(usage);
    if (!usage.verified) process.exitCode = 2;
} else if (mode === 'wait') {
    // Freeze this cutoff before the first retry. Do not move it when the tokens refresh.
    const first = await readTimings();
    assert(first.timing.owners.every(owner => owner.calls > 0));
    const until = Math.max(...first.records.map(r => r.after)) + 25;
    assert(until < Math.min(...['alpha','beta'].map(k => JSON.parse(file('guest-' + k + '.json')).end / 1000)));
    console.log('Waiting until',new Date(until * 1000).toISOString(),'on the Azure clock.');
    let now = first.now;
    while (now < until) {
        assert(until - now < 10800);
        await pause((until - now) * 1000);
        const next = await readTimings();
        assert(next.now > now);
        now = next.now;
    }
} else {
    assert(mode === 'timing');
    const {timing} = await readTimings();
    console.log(JSON.stringify(timing,null,2));
    if (!timing.verified) process.exitCode = 2;
}
