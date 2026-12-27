const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, readFileSync, statSync, renameSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket, WebSocketServer } = require('ws');
const { connect, validateSecret } = require('../dist');
const cli = require.resolve('../dist/cli');
const direct = 'ws://127.0.0.1:12345';
const invalidIdentity = { ...process.env, AZURE_TOKEN_CREDENTIALS:'invalid-for-direct-test' };

test('invalid CLI input fails without disclosing sensitive arguments or stdin', () => {
    for (const args of [
        ['invalid'], ['connect'], ['connect',direct,'--auth','bad'], ['connect',direct,'--auth'],
        ['connect',direct,'--vscode','--stdio'], ['connect',direct,'--identity','bad'],
        ['connect',direct,'--stdio','--stdio'], ['connect',direct,'--unknown','x'],
        ['connect',direct,'--auth','token','--stdio'], ['connect',direct + '/?tkn=private']
    ]) {
        const result = spawnSync(process.execPath,[cli,...args],{encoding:'utf8',input:'private\nkey',timeout:6000});
        assert.equal(result.status,1);
        assert.equal(result.stdout,'');
        assert.doesNotMatch(result.stderr,/private|tkn=|127\.0/);
    }
});

test('bounds the private credential stream', () => {
    const result = spawnSync(process.execPath, [cli,'connect',direct,'--auth','token','--stdio'],
        {encoding:'utf8',input:'s'.repeat(17000),timeout:5000});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.doesNotMatch(result.stderr,/ssss/);
    for (const value of ['too-short', 'a'.repeat(1025), 'a'.repeat(40)+'&']) {
        assert.throws(() => validateSecret({kind:'aca'}, value));
    }
    assert.throws(() => validateSecret({kind:'direct',auth:'none'},'extra'));
    assert.throws(() => validateSecret({kind:'direct',auth:'bearer'},'a\nb'));
});

test('a pending credential dialog cannot block shutdown', {timeout:2000}, async () => {
    const control = new AbortController();
    const pending = connect({target:direct,auth:'token'},{
        signal:control.signal, credential:() => new Promise(() => {})
    });
    control.abort();
    await assert.rejects(pending,/setup failed/);
    await assert.rejects(connect({target:direct,auth:'token'}));
    await assert.rejects(connect({target:direct}, {signal:control.signal}));
});

test('rejects malformed or binary frames and keeps other clients connected', {timeout:8000}, async t => {
    const server = new WebSocketServer({host:'127.0.0.1',port:0});
    await once(server,'listening');
    const seen = [];
    server.on('connection', peer => peer.on('message', data => seen.push(data.toString())));
    const bridge = await connect({target:'ws://127.0.0.1:' + server.address().port});
    t.after(() => { bridge.close(); server.close(); });
    const peer = new WebSocket(bridge.url);
    await once(peer, 'open');
    for (const payload of [Buffer.from('{"jsonrpc":"2.0"}'), 'truncated {', 'null']) {
        const client = new WebSocket(bridge.url);
        await once(client,'open');
        client.send(payload);
        await once(client,'close');
    }
    assert.equal(peer.readyState,WebSocket.OPEN);
    assert.deepEqual(seen,[]);
    peer.close();
    await once(peer, 'close');
});

function launch(t: import('node:test').TestContext, args: string[], directory?: string) {
    const child = spawn(process.execPath,[cli,'connect',direct,...args],{
        env: {...invalidIdentity, TMPDIR:directory,TEMP:directory,TMP:directory}
    });
    child.stdin.end();
    t.after(() => child.kill());
    return child;
}

test('endpoint publication never overwrites a file or removes a replacement', {timeout:12000}, async t => {
    const dir = mkdtempSync(join(tmpdir(),'endpoint-'));
    t.after(() => rmSync(dir,{recursive:true,force:true}));
    const file = join(dir,'new endpoint.json');
    const args = ['--endpoint-file',file];
    const child = launch(t,args,dir);
    for (let attempt = 0; attempt < 200 && !existsSync(file); attempt++) await wait(20);
    const {url} = JSON.parse(readFileSync(file,'utf8'));
    assert.ok(/^ws:\/\/127\.0\.0\.1:\d+\/\?tkn=[a-f0-9]{64}$/.test(url));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777,0o600);
    const [code] = await once(launch(t,args,dir),'exit');
    assert.equal(code,1);
    assert.equal(JSON.parse(readFileSync(file,'utf8')).url,url);
    renameSync(file,file+'.old');
    writeFileSync(file,'replacement');
    const done = once(child,'exit');
    child.kill();
    await done;
    assert.equal(readFileSync(file,'utf8'),'replacement');
});

test('default CLI profile contains only a disposable address and is removed on SIGTERM',
    {timeout:8000,skip:process.platform==='win32'},async t => {
    // On Windows child.kill() terminates the process without delivering SIGTERM.
    const dir = mkdtempSync(join(tmpdir(),'profile-'));
    t.after(() => rmSync(dir,{recursive:true,force:true}));
    const child = launch(t,[],dir);
    const [message] = await once(child.stderr,'data');
    assert.doesNotMatch(message.toString(),/tkn=|127\.0/);
    const path = /--user-data-dir '([^']+)'/.exec(message.toString())[1];
    const file = join(path,'User','settings.json');
    const settings = JSON.parse(readFileSync(file,'utf8'));
    assert.equal(settings['chat.tools.terminal.enableAutoApprove'],false);
    assert.notEqual(settings['chat.remoteAgentHosts'][0].address,direct);
    const done = once(child,'exit');
    child.kill();
    await done;
    assert.equal(existsSync(file),false);
});
