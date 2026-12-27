const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const { join, delimiter, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { WebSocketServer } = require('../../../packages/remote-ahp/node_modules/ws');

const tenant = 'aaaaaaaa-1111-4111-8111-111111111111', principal = 'bbbbbbbb-2222-4222-8222-222222222222';
const subscription = 'cccccccc-3333-4333-8333-333333333333', id = 'dddddddd-4444-4444-8444-444444444444';
const base = '/subscriptions/' + subscription + '/resourceGroups/group/providers/';
const group = base + 'Microsoft.App/sandboxGroups/approved';
const management = 'https://management.azuredevcompute.io/.default', ingress = 'https://auth.adcproxy.io/.default';
const devops = '499b84ac-1321-427f-aa17-267ca6975798';
const repoScope = devops + '/.default';
const arm = 'https://management.azure.com/.default', graph = 'https://graph.microsoft.com/User.Read';

// Exercise the real cross-platform executable resolver, then intercept the
// process boundary so no test can use a developer's actual Azure CLI login.
function mockCli(t: import('node:test').TestContext, delegatedScope?: string) {
    const folder = mkdtempSync(join(tmpdir(), 'mock-az-'));
    const file = process.platform==='win32' ? 'az.exe' : 'az';
    writeFileSync(join(folder,file),'',{mode:0o700});
    const path = process.env.PATH;
    process.env.PATH = folder + delimiter + path;
    const cli: {
        account: Record<string, unknown>, scopes: string[], calls: string[][], overrides: Record<string, unknown>,
        onIssue?: (scope: string) => void,
        intercept?: (args: string[], options: {signal: AbortSignal},
            done: (error: Error | null, stdout: string, stderr: string) => void) => boolean
    } = {
        account: {environmentName:'AzureCloud', state:'Enabled', tenantId:tenant, id:subscription,
            user:{type:'user',name:'Dev@example.org'}},
        scopes:[], calls:[], overrides:{}
    };
    const scopes = new Map([[devops,repoScope],['https://auth.adcproxy.io',ingress],['https://graph.microsoft.com/',graph],
        ['https://management.azure.com/',arm],['https://management.azuredevcompute.io',management]]);
    const mock = t.mock.method(require('node:child_process'),'execFile',(exe,args,options,done) => {
        assert.equal(basename(exe),file);
        assert.equal(options.shell,false);
        assert.notEqual(options.cwd,process.cwd());
        assert.ok(options.timeout>0 && options.maxBuffer>0 && options.signal);
        cli.calls.push(args);
        const suffix = ['--only-show-errors','--output','json'];
        if (cli.intercept?.(args,options,done)) return;
        if (args[1]==='show') {
            assert.deepEqual(args,['account','show',...suffix]);
            return done(null,JSON.stringify(cli.account),'');
        }
        const delegated = delegatedScope && args[5]===delegatedScope;
        assert.deepEqual(args,['account','get-access-token','--subscription',subscription,delegated?'--scope':'--resource',args[5],...suffix]);
        const scope = delegated ? delegatedScope : scopes.get(args[5]);
        assert.ok(scope);
        cli.scopes.push(scope);
        cli.onIssue?.(scope);
        done(null,JSON.stringify({tokenType:'Bearer',tenant,subscription,expires_on:Math.floor(Date.now()/1000)+3600,
            accessToken:'synthetic-'+scope,...cli.overrides}),'');
    });
    syncBuiltinESMExports();
    t.after(()=>{
        process.env.PATH=path;
        mock.mock.restore();
        syncBuiltinESMExports();
        rmSync(folder,{recursive:true,force:true});
        assert.ok(!JSON.stringify(cli.calls).includes('synthetic-'));
    });
    return cli;
}

async function mockAgents(t: import('node:test').TestContext,session,insiders,
    reply: (message: string) => string | undefined = message => message) {
    const echo = new WebSocketServer({host:'127.0.0.1',port:0});
    t.after(()=>{for (const client of echo.clients) client.terminate(); echo.close();});
    await once(echo,'listening');
    session.echoPort=echo.address().port;
    echo.on('connection',(client,request)=>{
        session.upgraded=request.headers.authorization==='Bearer synthetic-'+ingress && request.url==='/?tkn='+session.key;
        if (!session.upgraded) return client.terminate();
        client.on('message',data=>{
            const response = reply(data.toString());
            if (response !== undefined) client.send(response);
        });
    });
    captureLauncher(t,session,insiders);
}

function captureLauncher(t: import('node:test').TestContext, session, insiders: boolean) {
    if (!insiders) t.mock.method(require('node:child_process'),'spawn',(_,args)=>{
        assert.equal(args[0],'--agents');
        const dir=args[2];
        t.after(()=>rmSync(dir,{recursive:true,force:true}));
        session.registration=JSON.parse(readFileSync(join(dir,'User/settings.json')))['chat.remoteAgentHosts'][0];
        const proc=Object.assign(new EventEmitter(),{unref(){}});
        queueMicrotask(()=>proc.emit('spawn'));
        return proc;
    });
}

module.exports = { tenant, principal, subscription, id, base, group, management, ingress, repoScope, arm, graph, mockCli, mockAgents, captureLauncher };
