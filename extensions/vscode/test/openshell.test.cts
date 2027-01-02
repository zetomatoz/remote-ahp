const {test} = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const {prepareSandbox,NoSandboxCapacity} = require('../src/openShell.ts');

test('first sign-in posts once, polls using fresh credentials and reconnect reads only', async () => {
    let n = 0, approvals = 0;
    const requests = [];
    const states = [409,202,202,204,204];
    const run = () => prepareSandbox('dev.example',async () => String(++n),new AbortController().signal,
        async () => { approvals++; return true; }, async (url, init) => {
            assert.equal(url,'https://dev.example/v1/me/sandbox');
            assert.equal(init.redirect,'error');
            assert.equal(init.headers.Authorization,'Bearer ' + n);
            requests.push(init.method);
            return new Response(null,{status:states.shift()});
        },1);
    await run();
    await run();
    assert.deepEqual(requests,['GET','POST','GET','GET','GET']);
    assert.equal(approvals,1);
});

test('denials, ambiguous POST and cancellation stop without retry or fallback', async () => {
    for (const statuses of [[403],[409,500],[409,202,409],[409,409],[409,429]]) {
        let n = 0;
        await assert.rejects(prepareSandbox('dev.example',async () => 'test',new AbortController().signal,async () => true,
            async () => new Response(null,{status:statuses[n++] ?? 204}),1),statuses.includes(429) ? NoSandboxCapacity : Error);
        assert.equal(n,statuses.length);
    }
    const c = new AbortController();
    await assert.rejects(prepareSandbox('dev.example', async () => { c.abort();return 'test'; },
        c.signal,async () => true,async () => assert.fail()));
});
