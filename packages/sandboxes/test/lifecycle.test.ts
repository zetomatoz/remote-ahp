import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ManagedProvisioner, type ManagedProviders, type Recovery, type ProvisioningHooks } from '../dist/index.js';

// The in-process provider uses a queue name, a project slug and a socket path.
// None of these values has the shape of an Azure resource or an editor profile.
type Record = Recovery<string, string>;
const signal = new AbortController().signal;

function fixture() {
    const events: string[] = [];
    const records: Record[] = [];
    let verifier = '';
    const providers: ManagedProviders<string, string, string> = {
        gateway: {
            target:'queue',
            async profile() { return 'project'; },
            async verify(record) {
                if (record.target !== this.target || record.profile !== 'project') throw Error('Wrong owner');
                events.push('verify');
                return record.profile;
            }
        },
        credentials: {
            async status() { events.push('status'); return true; },
            async login() { return 'https://consent.example.org/'; },
            async confirm() { events.push('confirm'); }
        },
        egress: {
            async setAccess({id}, access, signal) {
                assert.equal(id, 'box');
                signal.throwIfAborted();
                events.push(access);
            }
        },
        sandbox: {
            async create({requestId}) {
                assert.equal(requestId, records[0].requestId);
                events.push('create');
                return 'box';
            },
            async waitUntilRunning() { events.push('ready'); },
            async checkout() { events.push('checkout'); },
            async start(_, digest) { events.push('start'); verifier = digest; return '/run/agent.sock'; },
            async remove(record, signal) {
                signal.throwIfAborted();
                assert.deepEqual(record, records.at(-1));
                events.push('remove');
            }
        }
    };
    const hooks: ProvisioningHooks<string, string, string> = {
        signal, report() {},
        async checkpoint(r) { records.push(r); events.push('save'); },
        async rolledBack() { events.push('clear'); },
        async saveKey(destination,key) {
            assert.equal(destination,'/run/agent.sock');
            assert.equal(createHash('sha256').update(key).digest('hex'),verifier);
            assert.ok(!JSON.stringify(records).includes(key));
            events.push('key');
        }
    };
    return {events,records,providers,hooks};
}

test('a non-Azure provider uses the same checkpoints, grant boundaries and key handoff',async () => {
    const {events, records, providers, hooks} = fixture();
    const client = new ManagedProvisioner(providers);
    await client.provision(await client.profile(signal),hooks);
    assert.equal(records[0].id,undefined);
    assert.equal(records[1].id,'box');
    assert.equal(records[0].requestId,records[1].requestId);
    assert.deepEqual(events,['verify','status','save','create','save','ready','read','checkout','close','start','key']);
    await assert.rejects(client.egress.grant(records[0],'read',signal),/Invalid/);
    await assert.rejects(client.egress.grant({...records[1],profile:'someone-else'},'write',signal),/owner/);
    await assert.rejects(client.remove({...records[1],target:'other'},signal),/owner/);
    await client.egress.grant(records[1],'write',signal);
    await client.egress.grant(records[1],'close',signal);
    await client.remove(records[1],signal);
    assert.deepEqual(events.slice(11),['verify','status','write','verify','close','verify','remove']);
});

test('a replacement consent adapter can block creation without touching the sandbox',async () => {
    const {events, providers, hooks} = fixture();
    const client = new ManagedProvisioner({...providers,credentials:{...providers.credentials,async status() { return false; }}});
    await assert.rejects(client.provision('project',hooks),/Connect/);
    assert.deepEqual(events,['verify']);
});

test('model consent is independent of checkout and never required for Git or cleanup', async () => {
    const {providers, events, records, hooks} = fixture();
    let connected = false;
    const client = new ManagedProvisioner({...providers, inferenceCredentials(profile) {
        assert.equal(profile, 'project');
        return {...providers.credentials, async status() { events.push('model'); return connected; }};
    }});
    await assert.rejects(client.provision('project',hooks), /model account/);
    assert.deepEqual(events, ['verify','status','model']);
    assert.equal(records.length, 0);
    connected = true;
    await client.provision('project', hooks);
    assert.deepEqual(events.slice(3,8), ['verify','status','model','save','create']);
    connected = false;
    events.length = 0;
    await client.egress.grant(records[1], 'read', signal);
    await client.egress.grant(records[1], 'close', signal);
    await client.remove(records[1], signal);
    assert.deepEqual(events, ['verify','status','read','verify','close','verify','remove']);
});

test('a failed close prevents startup and triggers independent cleanup',async () => {
    const {events, providers, hooks} = fixture();
    const setAccess = providers.egress.setAccess;
    providers.egress = {async setAccess(record,mode,cleanup) {
        await setAccess(record,mode,cleanup);
        if (mode === 'close' && signal === cleanup) throw Error('Close failed');
    }};
    await assert.rejects(new ManagedProvisioner(providers).provision('project',hooks),/Close failed/);
    assert.deepEqual(events.slice(-6),['close','verify','close','verify','remove','clear']);
    assert.ok(!events.includes('start'));
});

test('an unconfirmed create is reconciled once and the journal survives failed removal',async () => {
    const {events, providers, hooks, records} = fixture();
    providers.sandbox.create = async () => '';
    providers.sandbox.remove = async r => { assert.deepEqual(r,records[0]); throw Error('Unconfirmed'); };
    await assert.rejects(new ManagedProvisioner(providers).provision('project',hooks),/reconcile/);
    assert.deepEqual(events,['verify','status','save','verify']);
});

test('cancellation during checkout revokes access before deleting with a fresh deadline',async () => {
    const {events, providers, hooks} = fixture();
    const abort = new AbortController();
    providers.sandbox.checkout = async () => { abort.abort(); };
    await assert.rejects(new ManagedProvisioner(providers).provision('project',{...hooks,signal:abort.signal}),/abort/i);
    assert.deepEqual(events.slice(-6),['read','verify','close','verify','remove','clear']);
});

for (const removeFails of [false,true]) {
    test('a timed-out revoke leaves deletion its own deadline and ' +
        (removeFails ? 'retains the journal on timeout' : 'clears it after deletion'),async t => {
        const {events, providers, hooks} = fixture();
        const revoke = new AbortController();
        const deletion = new AbortController();
        const deadlines = [revoke, deletion];
        t.mock.method(AbortSignal,'timeout',(ms: number) => {
            assert.equal(ms,60000);
            return deadlines.shift()!.signal;
        });
        providers.sandbox.checkout = async () => { throw Error('Checkout failed'); };
        providers.egress.setAccess = async (_,mode,signal) => {
            if (mode === 'close') {
                assert.equal(signal,revoke.signal);
                revoke.abort();
                signal.throwIfAborted();
            }
        };
        providers.sandbox.remove = async (_,signal) => {
            events.push('remove');
            assert.equal(signal,deletion.signal);
            assert.equal(signal.aborted,false);
            if (removeFails) deletion.abort();
            signal.throwIfAborted();
        };
        await assert.rejects(new ManagedProvisioner(providers).provision('project',hooks),
            removeFails ? /reconcile/ : /Checkout failed/);
        assert.equal(revoke.signal.aborted,true);
        assert.equal(deletion.signal.aborted,removeFails);
        assert.deepEqual(events.filter(e => e === 'remove' || e === 'clear'),removeFails ? ['remove'] : ['remove','clear']);
    });
}

test('only a verified empty plan skips Git and cannot receive grants', async () => {
    const {providers, events, records, hooks} = fixture();
    const {checkout, ...sandbox} = providers.sandbox;
    const client = new ManagedProvisioner({
        gateway: providers.gateway, sandbox,
        checkoutPlan(profile) {
            assert.equal(profile, 'project');
            events.push('plan');
            return {kind: 'none'};
        }
    });
    await assert.rejects(client.provision('someone-else', hooks), /owner/);
    assert.deepEqual(events, []);
    await client.provision('project', hooks);
    assert.deepEqual(events, ['verify','plan','save','create','save','ready','start','key']);
    for (const mode of ['read','write','close'] as const) {
        await assert.rejects(client.egress.grant(records[1], mode, signal), /unavailable/);
    }
    await client.remove(records[1], signal);
    assert.deepEqual(events.slice(8), ['verify','plan','verify','plan','verify','plan','verify','remove']);
});

test('a failed key handoff for an empty workspace rolls back without a Git revoke', async () => {
    const {providers, hooks, events} = fixture();
    const client = new ManagedProvisioner({
        gateway: providers.gateway, sandbox: providers.sandbox, checkoutPlan: () => ({kind: 'none'})
    });
    await assert.rejects(client.provision('project', {...hooks, async saveKey() { throw Error('store failed'); }}), /store failed/);
    assert.deepEqual(events, ['verify','save','create','save','ready','start','verify','remove','clear']);
});

test('a planned Git checkout rechecks consent and never falls back to empty', async () => {
    const {providers, hooks, events, records} = fixture();
    const {gateway, sandbox, credentials, egress} = providers;
    let connected = false;
    const client = new ManagedProvisioner({gateway, sandbox, checkoutPlan: () => ({
        kind: 'git', credentials: {...credentials, async status() { return connected; }},
        egress, checkout: sandbox.checkout
    })});
    await assert.rejects(client.provision('project', hooks), /Connect/);
    assert.deepEqual(events, ['verify']);
    connected = true;
    await client.provision('project', hooks);
    assert.deepEqual(events.slice(-5), ['read','checkout','close','start','key']);
    connected = false;
    await assert.rejects(client.egress.grant(records[1], 'write', signal), /Connect/);
    await client.egress.grant(records[1], 'close', signal);
    assert.deepEqual(events.slice(-3), ['verify','verify','close']);
});

test('invalid checkout plans fail before the first checkpoint', async () => {
    const {providers, hooks, events} = fixture();
    const {gateway, sandbox} = providers;
    for (const invalid of [undefined, {}, {kind:'git'}, {kind:'unknown'}]) {
        const client = new ManagedProvisioner({gateway, sandbox, checkoutPlan: () => invalid as never});
        await assert.rejects(client.provision('project', hooks), /Invalid Managed checkout plan/);
    }
    assert.deepEqual(events, ['verify','verify','verify','verify']);
});
