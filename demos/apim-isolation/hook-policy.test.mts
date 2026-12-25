import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hookXml } from './hook-policy.mts';

const grant = {
    run: 'aaaabbbbcccc',
    sub: randomUUID(),
    tenant: randomUUID(),
    client: randomUUID(),
    principal: randomUUID(),
    owner: randomUUID(),
    sandbox: randomUUID(),
    fixture: randomUUID(),
    audience: randomUUID(),
    deadline: Date.now() + 600000
};
test('authorize only the designated proxy and sandbox before requesting an OAuth token', () => {
    const read = hookXml({ ...grant, mode: 'read' });
    const retrieve = read.indexOf('<get-authorization-context');
    for (const field of [
        grant.client,
        grant.principal,
        grant.tenant,
        grant.audience,
        grant.sandbox,
        grant.fixture,
        'armSandboxGroupResourceId',
        'sandboxId',
        'git-upload-pack',
        grant.sub,
        String(grant.deadline)
    ]) {
        assert(read.includes(field) && read.indexOf(field) < retrieve);
    }
    assert(read.includes('authorization-id="owner-' + grant.owner + '"'));
    assert(!read.includes('git-receive-pack'));
    assert(!/<(send-request|forward-request|cache-store|trace|set-backend-service)/.test(read));
    assert(read.includes('new JProperty("cacheTtlSeconds", 0)') && read.includes('no-store'));
    assert(read.includes('<on-error>') && read.includes('"type":"Deny"'));
    const write = hookXml({ ...grant, mode: 'write' });
    assert(write.includes('git-receive-pack'));
    assert(!hookXml({ ...grant, mode: 'deny' }).includes('get-authorization-context'));
});
test('the synthetic webhook proof is pinned to one subscription and excludes the managed variant', () => {
    const xml = hookXml({ ...grant, mode: 'read', audience: 'subscription' });
    assert(xml.includes('context.Subscription.Id != "proxy-' + grant.run + '"'));
    assert(!xml.includes('<validate-azure-ad-token'));
});
test('reject invalid grant inputs before building XML', () => {
    for (const bad of [
        { owner: '<bad>' },
        { deadline: Date.now() - 1 },
        { deadline: Date.now() + 86400000 },
        { fixture: grant.sandbox },
        { audience: 'any' },
        { run: '../outside' }
    ])
        assert.throws(() => hookXml({ ...grant, mode: 'read', ...bad }));
});
