import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, symlink, mkdir, realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadProject, loadProfile, groupRegion, runtimeConfig, resolveMachine, validatePlan, ProjectError } from '../dist/index.js';
import { runtimePolicy, sandboxRequest, verifyRuntimePolicy, portRequest, assignment } from '../dist/policy.js';

const sample = fileURLToPath(new URL('../../../demos/dotnet/',import.meta.url));
const image = 'mcr.microsoft.com/devcontainers/base:ubuntu';
const repo = 'https://github.com/owner/repo.git';
const commit = '1'.repeat(40);
const groupId = 'bbbbbbbb-2222-4222-8222-222222222222';
const file = 'remote-ahp.yaml';
const git = {git:repo,ref:'release/v1',subdirectory:'app'};
const fakeRoot = 'https://raw.githubusercontent.com/owner/repo/'+commit+'/app/';

async function temp(t:TestContext) {
    const dir = await realpath(await mkdtemp(join(tmpdir(),'ahp-project-')));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    return dir;
}

test('the selected .NET folder and split project produce the same four-file snapshot as inline YAML', async t=>{
    const profile = await loadProfile(join(sample,file));
    assert.deepEqual(Object.keys(profile.files).sort(),['.devcontainer/devcontainer.json','.gitignore','Hello.csproj','Program.cs']);
    assert.match(profile.environment.devcontainer!.image,/devcontainers\/dotnet@sha256/);
    assert.equal(profile.environment.model?.displayName,'ACA Foundry nano');
    assert.deepEqual(runtimeConfig(profile.environment).feeds,[]);
    assert.deepEqual(await loadProject({directory:sample}),profile);
    const root=await temp(t);
    const spec={version:1,source:{directory:'./app/'},sandbox:{aca:profile.manifest},
        ai:{harness:'copilot-cli',inference:'foundry',model:'gpt-5-nano',displayName:'ACA Foundry nano'}};
    await mkdir(join(root,'app','.devcontainer'),{recursive:true});
    for(const [name,data] of Object.entries(profile.files)) await writeFile(join(root,'app',name),data);
    await writeFile(join(root,file),JSON.stringify(spec));
    const inline=await loadProfile(join(root,file));
    assert.deepEqual(inline,{...profile,sourceDirectory:join(root,'app')});
    const policy=runtimePolicy(undefined,inline.environment,inline.manifest);
    assert.deepEqual(policy.rules![0].match,{host:'api.nuget.org',scheme:'https',methods:['GET','HEAD'],path:undefined});
    verifyRuntimePolicy(policy,undefined,inline.environment,inline.manifest);
    policy.rules![0].match.methods!.push('POST');
    assert.throws(()=>verifyRuntimePolicy(policy,undefined,inline.environment,inline.manifest));
});

test('folder snapshot respects nested ignores, secret exclusions, small paths, and the reviewed bytes', async t=>{
    const root=await temp(t);
    for(const dir of ['app','node_modules','.git','.ssh']) await mkdir(join(root,dir));
    for(const name of ['.env.local','.ssh/id_rsa','.git/config','node_modules/tool','host.key','token.pem','.npmrc',
        'app/secret.json','ignored','app/test.log','app/omit','app/code.ts','app/keep.log']) await writeFile(join(root,name),'first');
    await writeFile(join(root,'app','.gitignore'),'*.log\n!keep.log');
    await writeFile(join(root,'.gitignore'),'ignored\n');
    await writeFile(join(root,'.remote-ahpignore'),'app/omit\n!.env.local\n');
    const fromFolder=()=>loadProject({directory:root});
    const profile=await fromFolder();
    await writeFile(join(root,'app','code.ts'),'second');
    assert.deepEqual(Object.keys(profile.files).sort(),['.gitignore','app/.gitignore','app/code.ts','app/keep.log']);
    assert.equal(Buffer.from(profile.files['app/code.ts']).toString(),'first');
    assert.equal(profile.environment.devcontainer,undefined);
    if(process.platform!=='win32') {
        await symlink(join(root,'app'),join(root,'link'));
        await assert.rejects(fromFolder(),ProjectError);
        await rm(join(root,'link'));
        await symlink(join(root,'missing'),join(root,'.devcontainer.json'));
        await assert.rejects(fromFolder(),ProjectError);
        await rm(join(root,'.devcontainer.json'));
    }
    await writeFile(join(root,'app','large'),Buffer.alloc(1024*1024+1));
    await assert.rejects(fromFolder(),ProjectError);
    await rm(join(root,'app','large'));
    for(let i=0;i<100;i++) await writeFile(join(root,'file'+i),'');
    await assert.rejects(fromFolder(),ProjectError);
    await assert.rejects(loadProject({directory:root},AbortSignal.abort()),{name:'AbortError'});
});

test('two standard definitions need a choice. The named override is relative to the project root',async t=>{
    const root=await temp(t);
    const definition = JSON.stringify({image});
    await writeFile(join(root,'.devcontainer.json'),definition);
    assert.equal((await loadProject({directory:root})).devcontainerPath,'.devcontainer.json');
    for(const dir of ['.devcontainer','alternative']){
        await mkdir(join(root,dir));
        await writeFile(join(root,dir,'devcontainer.json'),definition);
    }
    await assert.rejects(loadProject({directory:root}),/one definition/);
    await writeFile(join(root,file),'version: 1\ndevcontainer: alternative/devcontainer.json');
    assert.equal((await loadProfile(join(root,file))).devcontainerPath,'alternative/devcontainer.json');
    await writeFile(join(root,'alternative','devcontainer.json'),JSON.stringify({image,build:{context:'..'}}));
    await assert.rejects(loadProfile(join(root,file)),/dev container/);
    await writeFile(join(root,file),'version: 1\nsource: {directory: alternative}');
    await assert.rejects(loadProject({directory:root}),/cannot redirect/);
});

test('invalid, ambiguous and unsupported YAML fails without printing file contents or reading outside its root',async t=>{
    const root=await temp(t);
    const path=join(root,file);
    for(const body of ['version: 2','version: 1\n---\nversion: 1','version: !!int 1','version: &label 1',
        'version: 1\nsource: *unknown','version: 1\nversion: 1','version: 1\n__proto__: {}','version: 1\nregion: westus',
        'version: 1\nsandbox: {aca: {ports: [{port: 80}]}}','version: 1\nsource: {directory: ../outside}',
        'version: 1\nsandbox: {aca: /tmp/test.yaml}','version: 1\nsandbox: {aca: missing.yaml}',
        'version: 1\nai: ../outside.yaml','version: 1\ndevcontainer: ../devcontainer.json','version: 1\ndevcontainer: absent/devcontainer.json',
        'version: 1\nnuget: {}','version: 1\nai: {harness: unknown, inference: foundry, model: example}',
        'version: 1\nai: {harness: copilot-cli, inference: foundry, model: sample, key: secret-value}',
        'version: 1\nsource: {directory: ., git: https://github.com/owner/repo}',
        'version: 1\nsource: {git: https://user:secret-value@github.com/owner/repo.git}',
        'version: 1\nsandbox: {aca: {labels: {a: &b test, b: *b}}}', 'version: 1\n'+'#'.repeat(262145)]){
        await writeFile(path,body);
        await assert.rejects(loadProfile(path),e=>e instanceof ProjectError && !e.message.includes('secret-value'),body.slice(0,50));
    }
    if(process.platform!=='win32'){
        await symlink(join(root,file),join(root,'outside.yaml'));
        await writeFile(path,'version: 1\nsandbox: {aca: outside.yaml}');
        await assert.rejects(loadProfile(path),ProjectError);
    }
});

test('a Git ref is resolved once. A pinned dev container is reviewed before provisioning and never uploaded',async t=>{
    const calls:string[]=[];
    t.mock.method(globalThis,'fetch', async (url:string,options:RequestInit)=>{
        calls.push(url);
        assert.equal(options.redirect,'error');
        assert.equal(options.credentials,'omit');
        assert.equal(new Headers(options.headers).has('Authorization'),false);
        if (url==='https://api.github.com/repos/owner/repo/commits/release%2Fv1') return new Response(commit);
        assert.ok(url.startsWith(fakeRoot));
        if(url.endsWith('/.devcontainer/devcontainer.json')) return new Response(JSON.stringify({image,postCreateCommand:'echo ready'}));
        return new Response(null,{status:404});
    });
    const root=await temp(t);
    await writeFile(join(root,file),JSON.stringify({version:1,source:git,ai:{harness:'copilot-cli',inference:'foundry',model:'x',effortLevel:'low'}}));
    const p=await loadProfile(join(root,file));
    const config=runtimeConfig(p.environment);
    assert.deepEqual(config.checkout,{...git,commit});
    assert.equal(config.projectFolder,'/workspace/app');
    assert.equal(config.copilot.effortLevel,'low');
    assert.equal(config.postCreateCommand,'echo ready');
    assert.deepEqual(p.files,{});
    assert.equal(calls.length,3);
    const policy=runtimePolicy(undefined,p.environment);
    assert.deepEqual(policy.rules!.map(rule=>rule.match.path),['/owner/repo.git/info/refs','/owner/repo.git/git-upload-pack']);
    assert.ok(policy.rules!.every(rule=>rule.action!.type==='Allow' && !rule.action?.headers));
    verifyRuntimePolicy(policy,undefined,p.environment);
});

test('untrusted Git input, unexpected metadata, redirects and failed discovery never fall back to local files',async t=>{
    const fetch=t.mock.method(globalThis,'fetch',async()=>new Response('secret-value'));
    for(const source of [{git:'ssh://github.com/team/proj'},{git:repo+'?secret-value'},{git:'https://other.example.org/org/repo'},
        {...git,ref:'..'},{...git,subdirectory:'../app'},{...git,ref:'x?y'},{...git,ref:'--upload-pack'}]){
        await assert.rejects(loadProject(source),ProjectError);
    }
    assert.equal(fetch.mock.callCount(),0);
    await assert.rejects(loadProject(git),/GitHub/);
    fetch.mock.mockImplementation(async()=>new Response(commit));
    await assert.rejects(loadProject({...git,ref:'2'.repeat(40)}),/GitHub/);
    fetch.mock.mockImplementation(async()=>new Response(null,{status:302}));
    await assert.rejects(loadProject(git),/GitHub/);
    fetch.mock.mockImplementation(async()=>new Response('a'.repeat(129)));
    await assert.rejects(loadProject(git),/GitHub/);
    fetch.mock.mockImplementation(async url=>new Response(String(url).includes('/commits/')?commit:'version: 1\nsource: {directory: ../elsewhere}'));
    await assert.rejects(loadProject(git),/cannot redirect/);
    assert.throws(()=>runtimeConfig({checkout:{...git,commit:'main'}}));
});

test('native ACA options preserve units and ownership while rejecting unsupported capabilities',()=>{
    const native={diskId:groupId,resources:{cpu:'4000m',memory:'8192Mi',disk:'64Gi'},customerVnetConnectionName:'work',
        lifecycle:{autoSuspendPolicy:{enabled:true,interval:600}},labels:{team:'dotnet'}};
    const request=sandboxRequest({'remote-ahp':'owner'},{network:'public',vnetConnection:'work'},undefined,native);
    assert.deepEqual(request.resources,native.resources);
    assert.equal(request.lifecycle!.autoSuspend!.interval,600);
    assert.equal(request.lifecycle!.autoDelete!.trigger,'AfterCreation');
    assert.deepEqual(request.labels,{'remote-ahp':'owner',team:'dotnet'});
    assert.deepEqual(request.sourcesRef!.diskImage,{id:groupId,isPublic:false});
    assert.throws(()=>sandboxRequest({},{network:'public'},undefined,native));
    assert.throws(()=>resolveMachine(native,{name:'azure-dev'}));
    const match={host:'registry.npmjs.org',methods:['GET','HEAD'],path:'/package/*'};
    const action={type:'Allow'};
    const egress=(rule:object)=>({egressPolicy:{defaultAction:'Deny',rules:[rule]}});
    assert.equal(resolveMachine(egress({match,action})).rules[0].match.path,match.path);
    for (const bad of [{...native,disk:'azure-dev'},{...native,diskId:'bad'},{ports:[]},{region:'other'},
        {labels:{'remote-ahp':'overwrite'}},{disk:'../bad'},{...native,resources:{...native.resources,extra:'x'}},
        {...native,resources:{cpu:'24000m',memory:'16Gi'}},{lifecycle:{autoDeletePolicy:{enabled:false}}},
        {lifecycle:{autoSuspendPolicy:{enabled:true,interval:0}}},{egressPolicy:{defaultAction:'Allow'}},
        egress({match,action:{type:'Transform'}}),egress({match:{...match,methods:['POST']},action}),
        ...['*','*.com','169.254.169.254','github.com','demo.services.ai.azure.com'].map(host=>egress({match:{...match,host},action}))]){
        assert.throws(()=>resolveMachine(bad));
    }
});

test('the existing group supplies the regional management and ingress authorities',()=>{
    const region=groupRegion('westeurope','https://management.westeurope.azuredevcompute.io/');
    const group={region,subscriptionId:groupId,resourceGroup:'existing',sandboxGroup:'group'};
    const developer={tenantId:groupId,objectId:groupId};
    const route={network:'private' as const,domain:'demo.westeurope.azurecontainerapps.io',ip:'10.0.0.1'};
    validatePlan(group,developer,route);
    assert.throws(()=>validatePlan(group,developer,{...route,domain:'demo.eastus2.azurecontainerapps.io'}));
    assert.throws(()=>groupRegion('eastus2','https://management.westeurope.azuredevcompute.io'));
    assert.throws(()=>groupRegion('westeurope.evil.org'));
    const port={...portRequest(developer),url:'https://example.westeurope.adcproxy.io'};
    assert.equal(assignment(groupId,[port],developer,{network:'public'},region).host,'example.westeurope.adcproxy.io');
    assert.throws(()=>assignment(groupId,[port],developer,{network:'public'},'eastus2'));
});

test('the packaged setup script fetches the reviewed commit and runs setup inside the chosen subdirectory',async t=>{
    const root=await temp(t);
    const original=join(root,'origin'), home=join(root,'home'), workspace=join(root,'workspace');
    await mkdir(join(original,'app'),{recursive:true});
    await mkdir(home);
    await mkdir(workspace);
    const env={...process.env, HOME:home, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:join(home,'.gitconfig'),
        GIT_ALLOW_PROTOCOL:'file', GIT_TERMINAL_PROMPT:'0', GIT_CONFIG_COUNT:'1',
        GIT_CONFIG_KEY_0:'url.'+pathToFileURL(original).href+'.insteadOf', GIT_CONFIG_VALUE_0:repo};
    const run=(...args:string[])=>execFileSync('git',args,{cwd:original,env,encoding:'utf8'}).trim();
    run('init','-q','-b','main');
    run('config','user.email','dev@example.org');
    run('config','user.name','Test Developer');
    await writeFile(join(original,'app','note'),'reviewed');
    run('add','.');
    run('commit','-qm','first');
    const sha=run('rev-parse','HEAD');
    await writeFile(join(original,'app','note'),'different');
    run('commit','-am','second');
    const config=runtimeConfig({checkout:{...git,commit:sha},devcontainer:{image,
        postCreateCommand:[process.execPath,'-e','require("fs").copyFileSync("note","result")']}});
    const script=await readFile(new URL('../assets/configure.sh',import.meta.url),'utf8');
    const body=script.split("ahp-workspace node -e '")[1].split("' < runtime.json")[0];
    execFileSync(process.execPath,['-e',body],{cwd:workspace,env,input:JSON.stringify(config)});
    assert.equal(await readFile(join(workspace,'app','result'),'utf8'),'reviewed');
    assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:workspace,env,encoding:'utf8'}).trim(),sha);
    await assert.rejects(readFile(join(home,'.nuget','NuGet','NuGet.Config')),{code:'ENOENT'});
});
