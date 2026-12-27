// Trusted lab operator. One invocation per step so a test can be resumed or cleaned up.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { checkGateway, control } from './hook-manager.mts';
import { arm, group, guid, rg, service, tag, tenant, waitFor } from './lab.mts';
import { oboCheckXml, oboXml } from './obo-policy.mts';
import { bind, create, deny, infer, remove } from './obo-aca.mts';

const { sub, alpha, beta, account } = process.env;
assert(sub && guid.test(sub) && tenant === process.env.tenant);
assert(alpha && beta && guid.test(alpha) && guid.test(beta) && alpha !== beta);
assert(account && /^[a-z][a-z0-9]{2,40}$/.test(account));
const [task, label, variant = 'own', phase = 'initial'] = process.argv.slice(2);
assert(label === 'alpha' || label === 'beta');
assert(['own','cross','swap','none'].includes(variant) && /^[a-z-]{1,32}$/.test(phase));
const dir = 'tests/results/obo-' + tag + '/';
const read = (name: string) => JSON.parse(readFileSync(dir + name + '.json','utf8'));
const append = (name: string, data: object) =>
    appendFileSync(dir + name + '.jsonl', JSON.stringify(data) + '\n', {mode:0o600});
const state = read('directory');
assert(state.sub === sub && state.tag === tag && state.tenant === tenant);
assert.deepEqual(state.users, [alpha,beta]);
const app = state.apps;
const owner = label === 'alpha' ? alpha : beta;
const other = label === 'alpha' ? beta : alpha;
const mi = read('mi');
const pilot = { run:tag, sub, rg, group, tenant, owner, miId:mi.id, account, deployment:'gpt-5-nano' };
const file = dir + 'guest-' + label + '.json';
const guest = existsSync(file) ? read('guest-' + label) : undefined;
const api = '/apis/obo';
const marker = 'Remote AHP OBO ' + tag;
const operator = { client:'04b07795-8ddb-461a-bbee-02f9e1bf7b46', oid:alpha, audience:app.hook.appId, scope:'Pilot.Check' };
const root = 'https://' + service + '.azure-api.net/obo/';
const route = variant === 'cross' ? (label === 'alpha' ? 'beta-own' : 'alpha-own') : label + '-' + variant;
const hook = { endpoint:root + route, resource:'api://' + app.hook.appId };
const groupId = new URL(arm).pathname + '/providers/Microsoft.App/sandboxGroups/' + group;

async function put(path: string, properties: object) {
    await control(path, 'PUT', {properties});
}

async function configure(revoked: boolean) {
    await checkGateway();
    if (!(await control(api, 'GET', undefined, [200,404]))?.id) {
        assert(!revoked);
        await put(api, {displayName:marker, path:'obo', protocols:['https'], subscriptionRequired:false});
    }
    const {properties} = await control(api);
    assert(properties.displayName === marker && properties.path === 'obo' && !properties.serviceUrl && !properties.subscriptionRequired);
    assert(!(await control(api + '/diagnostics')).value.length);
    for (const mode of ['own','swap']) {
        const settings = {
            tenant, groupId, sandbox:guest.id, owner, account:pilot.account, audience:app.hook.appId,
            client:mi.clientId, principal:mi.principalId, middleTierId:app.middle.appId,
            authorizationClientId:app.client.appId, providerId:'obo', connectionId:'dev-' + (mode === 'swap' ? other : owner),
            deadline:guest.end, revoked, evidenceAccount:'ahpobo' + tag
        };
        for (const check of [false,true]) {
            const value = check ? oboCheckXml(settings, operator) : oboXml(settings);
            const name = (check ? 'check-' : '') + label + '-' + mode;
            const path = api + '/operations/' + name;
            const operation = await control(path, 'GET', undefined, [200,404]);
            if (!operation?.id) {
                if (revoked) continue;
                await put(path, {displayName:name, method:'POST', urlTemplate:'/' + name});
            } else assert(operation.properties.method === 'POST' && operation.properties.urlTemplate === '/' + name);
            await put(path + '/policies/policy', {format:'xml', value});
        }
    }
}

// The check route can report a stage and lifetimes. It cannot return a transform.
async function probe() {
    assert(variant === 'own' || variant === 'swap');
    const access = execFileSync('az', ['account','get-access-token','--subscription',pilot.sub,
        '--resource',hook.resource,'--query','accessToken','-o','tsv'], {
        encoding:'utf8', stdio:['ignore','pipe','ignore'], timeout:45_000
    }).trim();
    const r = await fetch(root + 'check-' + route, {
        method:'POST', headers:{Authorization:'Bearer ' + access}, redirect:'error', signal:AbortSignal.timeout(60_000)
    });
    const result: Record<string,unknown> = {label,variant,code:r.status};
    const allowed = ['status','stage','serverTime','ownerMatch','assertionIat','assertionExp','expiresIn','extExpiresIn','aadsts'];
    for (const [k,v] of Object.entries(await r.json().catch(() => ({})))) {
        if (allowed.includes(k) && (typeof v === 'boolean' || Number.isSafeInteger(v) ||
            typeof v === 'string' && /^[a-z]{1,18}$/.test(v))) result[k] = v;
    }
    console.log(result);
    append('checks',result);
    assert(r.ok && (variant === 'swap' ? result.stage === 'owner' && result.ownerMatch === false :
        phase === 'revoked' ? result.stage === 'revoked' : result.status === 'ok' && result.ownerMatch === true));
}

async function disconnect() {
    await checkGateway();
    const provider = '/authorizationProviders/obo';
    const props = (await control(provider)).properties;
    assert(props.displayName === 'remote-ahp-obo-' + tag &&
        props.oauth2.grantTypes.authorizationCode.clientId === app.client.appId);
    const connection = provider + '/authorizations/dev-' + owner;
    await control(connection,'DELETE',undefined,[200,202,204,404]);
    await waitFor(async () => !(await control(connection,'GET',undefined,[200,404]))?.id,12);
}

if (task === 'disconnect') await disconnect();
else if (task === 'create') {
    assert(!guest);
    const end = Date.now() + 10_740_000;
    const id = await create(pilot);
    writeFileSync(file,JSON.stringify({id,end}) + '\n',{flag:'wx',mode:0o600});
} else {
    assert(guest && guid.test(guest.id));
    if (task === 'configure' || task === 'revoke') await configure(task === 'revoke');
    else if (task === 'bind') {
        assert(variant !== 'none');
        await bind(pilot,guest.id,hook);
    } else if (task === 'infer') {
        const r = await infer(pilot,guest.id,variant === 'none' ? null : hook);
        append('calls',{label,phase,variant,owner,at:r.startedAt,input:r.usage?.input_tokens,output:r.usage?.output_tokens,...r});
        console.log(label,phase,variant,r);
        if (variant === 'own' && phase !== 'revoked') assert(r.status === 200 && r.matched && r.usage);
        else assert(r.status === 403 && !r.matched && !r.usage);
    } else if (task === 'deny') await deny(pilot,guest.id);
    else if (task === 'remove') await remove(pilot,guest.id);
    else if (task === 'probe') await probe();
    else assert.fail('Unknown pilot command.');
}
console.log(label,task,'complete');
