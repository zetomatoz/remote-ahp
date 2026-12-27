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
