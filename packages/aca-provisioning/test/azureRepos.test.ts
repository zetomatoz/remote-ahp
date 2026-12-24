import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SandboxExecSession, SandboxesOperations } from '@azure/containerapps-sandbox';
import { loadProfile, loadProject, ProjectError, runtimeConfig } from '../dist/index.js';
import { fetchAzureRepo, transfer } from '../dist/azureRepos.js';
import { runtimePolicy } from '../dist/policy.js';

const repo = 'https://dev.azure.com/tailspin/Tools%20Team/_git/Test%20Repo';
const url = repo.replace('https://','https://tailspin@');
const auth = 'synthetic-access';
const sha = 'a'.repeat(40);
const commitResponse = (commitId = sha) => Response.json({value:[{commitId}]});
const opts = { headers: { 'Content-Type':'application/x-git-upload-pack-advertisement' } };

async function temp(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(),'ahp-private-'));
    t.after(()=>rm(root, {recursive:true,force:true}));
    return root;
}

test('private Azure Repos uses one pinned commit, local YAML and no sandbox network permission',async t=>{
    const root = await temp(t);
    const file = join(root,'remote-ahp.yaml');
    await writeFile(file,'version: 1\nsource:\n  git: '+url+'\n  ref: feature/one\n  subdirectory: hello\n');
    const calls: string[] = [];
    t.mock.method(globalThis,'fetch',async (input:string, options:RequestInit)=>{
        const u = new URL(input);
        assert.equal(options.redirect,'error');
        assert.equal(options.credentials,'omit');
        assert.equal(new Headers(options.headers).get('Authorization'),'Bearer '+auth);
        assert.equal(u.origin, 'https://dev.azure.com');
        assert.ok(u.pathname.startsWith('/tailspin/Tools%20Team/_apis/git/repositories/Test%20Repo/'));
        assert.equal(u.searchParams.get('api-version'),'7.1');
        if (u.pathname.endsWith('/commits')) {
            assert.equal(u.searchParams.get('searchCriteria.itemVersion.versionType'),'branch');
            assert.equal(u.searchParams.get('searchCriteria.itemVersion.version'),'feature/one');
            return commitResponse();
        }
        assert.ok(u.pathname.endsWith('/items'));
        assert.equal(u.searchParams.get('versionDescriptor.versionType'),'commit');
        assert.equal(u.searchParams.get('versionDescriptor.version'),sha);
        const path = u.searchParams.get('path')!;
        calls.push(path);
        return path.endsWith('/devcontainer.json') ? new Response('{"image":"mcr.microsoft.com/devcontainers/dotnet:10"}') :
            new Response(null,{status:404});
    });
    const profile = await loadProfile(file,undefined,async (address,signal)=>{
        assert.equal(address,repo); assert.ok(!signal.aborted);return auth;
    });
    assert.deepEqual(profile.environment.checkout,{git:repo,ref:'feature/one',commit:sha,subdirectory:'hello'});
    assert.deepEqual(calls,['/hello/.devcontainer/devcontainer.json','/hello/.devcontainer.json']);
    assert.deepEqual(profile.files,{});
    assert.equal(profile.devcontainerPath,'.devcontainer/devcontainer.json');
    assert.ok(!JSON.stringify(profile).includes(auth));
    assert.ok(!JSON.stringify(runtimePolicy(undefined,profile.environment)).includes('dev.azure.com'));
});

test('default branch, explicit branches, tags and SHA use Azure DevOps version descriptors',async t=>{
    const observed: (string|null)[][]=[];
    t.mock.method(globalThis,'fetch',async (input:string)=>{
        const url = new URL(input);
        if (!url.pathname.endsWith('/commits')) return new Response(null,{status:404});
        assert.equal(url.searchParams.get('searchCriteria.$top'),'1');
        observed.push(['versionType','version'].map(k=>url.searchParams.get('searchCriteria.itemVersion.'+k)));
        return commitResponse();
    });
    for (const ref of [undefined,'refs/heads/team/main','refs/tags/v1.0',sha]) {
        const profile=await loadProject({git:repo,ref},undefined,async()=>auth);
        assert.equal(profile.environment.checkout?.commit,sha);
    }
    assert.deepEqual(observed,[[null,null],['branch','team/main'],['tag','v1.0'],['commit',sha]]);
});

test('no credential for malformed or redirected sources, missing consent, mismatched pins or failed metadata',async t=>{
    const fetch = t.mock.method(globalThis,'fetch', async ()=>commitResponse());
    let issued = 0;
    const token = async ()=>{ issued++; return auth; };
    for(const git of [repo+'?key=x',repo+'#a',repo+'/other',repo.replace('/_git/','/../_git/'),
        repo.replace('dev.azure.com','dev.azure.com.evil.test'),repo.replace('.com/','.com:443/'),
        repo.replace('Team','%2e%2e%2f'),repo.replace('Tools','%5cTools'),url.replace('tailspin@','dev:token@'),
        url.replace('tailspin@','person@'),repo.replace('https:','http:'),repo.replace('Test','%0aTest')]) {
        await assert.rejects(loadProject({git},undefined,token),ProjectError);
    }
    assert.equal(issued,0);
    await assert.rejects(loadProject({git:repo}),ProjectError);
    await assert.rejects(loadProject({git:repo},AbortSignal.abort(),token),{name:'AbortError'});
    assert.equal(fetch.mock.callCount(),0);
    await assert.rejects(loadProject({git:repo,ref:'b'.repeat(40)},undefined,token),ProjectError);
    for (const response of [new Response(auth,{status:401}), new Response(null,{status:302}),
        new Response(auth,{headers:{'content-type':'text/html'}}),commitResponse('HEAD'),Response.json({value:[]})]) {
        fetch.mock.mockImplementation(async ()=>response);
        await assert.rejects(loadProject({git:repo},undefined,token),
            (e:Error)=>e instanceof ProjectError && !e.message.includes(auth));
    }
});

test('a real isolated Git client fetches a private pinned revision through the relay without a local checkout', {timeout:30_000}, async t=>{
    const root = await temp(t);
    const origin = join(root,'origin'), folder = join(root,'workspace'), home = join(root,'home');
    for(const dir of [origin, folder, home]) await mkdir(dir);
    const env = {...process.env, HOME:home, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:join(home,'.gitconfig'),
        GIT_TERMINAL_PROMPT:'0', NO_PROXY:'127.0.0.1'};
    const git = (cwd:string,...args:string[])=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim();
    git(origin,'init','-q','-b','main');
    git(origin,'config','user.email','fixture@example.org');
    git(origin,'config','user.name','Fixture');
    const contents = randomBytes(210_000);
    await writeFile(join(origin,'file'),contents);
    git(origin,'add','.');
    git(origin,'commit','-qm','initial');
    git(origin,'commit','--allow-empty','-qm','reviewed');
    const commit = git(origin,'rev-parse','HEAD');
    git(origin,'tag','reviewed');
    await writeFile(join(origin,'file'),'moved');
    git(origin,'commit','-qam','new revision');
    const checkout = {git:repo,ref:'refs/tags/reviewed',commit};
    const calls:string[]=[];
    t.mock.method(globalThis,'fetch',async (input:string, options:RequestInit)=>{
        assert.equal(options.redirect,'error');
        assert.equal(options.credentials,'omit');
        assert.equal(new Headers(options.headers).get('Authorization'),'Bearer '+auth);
        const refs = options.method==='GET';
        assert.equal(input,repo+(refs?'/info/refs?service=git-upload-pack':'/git-upload-pack'));
        calls.push(options.method!);
        const result=execFileSync('git',['upload-pack','--stateless-rpc',...(refs?['--advertise-refs']:[]),origin],
            {env,input:options.body as Buffer});
        const body=refs?Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'),result]):result;
        return new Response(new Uint8Array(body), {headers:{'Content-Type':new Headers(options.headers).get('Accept')!}});
    });
    let closed = false;
    const api = {
        async startExecSession(id:string, request:{arguments:string[],allocateTerminal:boolean,enableStandardInput:boolean}){
            assert.equal(id,'sandbox'); assert.equal(request.allocateTerminal,false); assert.ok(request.enableStandardInput);
            assert.ok(!JSON.stringify(request).includes(auth));
            assert.equal(request.arguments.at(-1),commit);
            const child=spawn(process.execPath,[fileURLToPath(new URL('../dist/checkout.js',import.meta.url)), commit],{cwd:folder,env});
            const output=child.stdout[Symbol.asyncIterator]();
            const exit=once(child,'exit');
            return {
                async receive(){
                    const next=await output.next();
                    return next.done?{type:'exitCode',exitCode:(await exit)[0]}:{type:'stdout',data:next.value};
                },
                async sendInput(data:Buffer) {
                    assert.ok(!data.includes(auth));
                    for (let i=0;i<data.length;i+=3001) if (!child.stdin.write(data.subarray(i,i+3001))) await once(child.stdin,'drain');
                },
                async close(){closed=true;child.kill();await exit;}
            };
        }
    } as unknown as SandboxesOperations;
    await fetchAzureRepo(api,'sandbox',checkout,async address=>{assert.equal(address,repo);return auth;},
        'acadev','/workspace',AbortSignal.timeout(20_000));
    assert.equal(closed,true);
    assert.equal(calls[0],'GET');assert.ok(calls.includes('POST'));
    const body = (await readFile(new URL('../assets/configure.sh',import.meta.url),'utf8'))
        .split("ahp-workspace node -e '")[1].split("' < runtime.json")[0];
    execFileSync(process.execPath,['-e',body],{cwd:folder,env,input:JSON.stringify(runtimeConfig({checkout}))});
    assert.equal(git(folder,'rev-parse','HEAD'),commit);
    assert.equal(git(folder,'rev-list','--count','HEAD'),'1');
    assert.equal(git(folder,'remote','get-url','origin'),repo);
    assert.deepEqual(await readFile(join(folder,'file')),contents);
    assert.ok(!git(folder,'config','--local','--list').includes(auth));
});

test('reject unapproved smart HTTP requests and non-Git responses before forwarding',async t=>{
    const fetch=t.mock.method(globalThis,'fetch',async ()=>new Response(null,{status:302}));
    let writes=0;
    const events=(lines:string[])=>({
        async receive(){return lines.length?{type:'stdout',data:Buffer.from(lines.shift()!)}:{type:'exitCode',exitCode:0};},
        async sendInput(){writes++;}
    } as unknown as SandboxExecSession);
    const run=(lines:string[])=>transfer(events(lines),{git:repo,commit:sha},auth,AbortSignal.timeout(1000));
    await assert.rejects(run(['arbitrary\n']));
    await assert.rejects(run(['x'.repeat(8193)]));
    assert.equal(fetch.mock.callCount(),0);
    await assert.rejects(run(['re','fs\n']));
    assert.equal(writes,0);
    fetch.mock.mockImplementation(async ()=>new Response('ad',opts));
    for (const line of ['refs','not git',Buffer.from('0032want '+ 'b'.repeat(40)+'\n000ddeepen 1\n00000009done\n').toString('base64')]) {
        await assert.rejects(run(['refs\n',line+'\n']));
    }
    assert.equal(fetch.mock.callCount(),4);
});
