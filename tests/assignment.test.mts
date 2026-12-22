import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { names } from '../demos/vscode-aca/dist/azure.js';
import { journal } from '../demos/vscode-aca/dist/state.js';
import { assignment, portRequest } from '../packages/aca-provisioning/dist/policy.js';
import { resolveHost, validateSecret } from '../packages/remote-ahp/dist/index.js';

for (const network of ['public', 'private'] as const) {
    test(`the client resolves a ${network} operator assignment before and after key removal`, async t => {
        const root = await mkdtemp(join(tmpdir(), 'remote-ahp-map-'));
        t.after(() => rm(root, { recursive: true, force: true }));
        const id = 'bbbbbbbb-2222-4222-8222-222222222222';
        const subscription = 'aaaaaaaa-1111-4111-8111-111111111111';
        const record = { subscription, owner: 'c'.repeat(32), private: network === 'private' ? {
            rg: 'example', group: 'acawss-sg-aaaaaaaaaaaaa', account: 'example'
        } : undefined };
        const state = journal(root, record);
        const developer = { objectId: id, tenantId: subscription };
        const route = network === 'public' ? { network } :
            { network, domain: 'example.eastus2.azurecontainerapps.io', ip: '10.203.0.1', vnetConnection: 'example' };
        const url = 'https://host.' + (route.domain ?? 'eastus2.adcproxy.io');
        const entry = assignment(id, [{ ...portRequest(developer), url }], developer, route);
        const owner = { ...names(record).group, label: network + '-123456abcdef' };
        await state.begin();
        await state.checkpoint(owner);
        await state.checkpoint({ ...owner, sandboxId: id });
        await state.saveKey(entry, randomBytes(32).toString('hex'));
        const sessionsFile = await state.publish(entry);
        const request = { target: 'demo', sessionsFile };
        const destination = resolveHost(request);
        assert.ok(destination.kind === 'aca' && destination.network === network && destination.id === id);
        const key = await readFile(join(dirname(sessionsFile), 'host.key'), 'utf8');
        validateSecret(destination, key);
        await state.forget();
        assert.deepEqual(resolveHost(request), destination);
        assert.deepEqual(await state.recover(), { ...owner, sandboxId: id });
        await state.complete();
    });
}
