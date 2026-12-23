import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { acrDiskRequest, importAcrDisk, loadProfile, runtimeConfig, validateEnvironment,
    workloadIdentities, type Environment } from '../dist/index.js';
import { runtimePolicy, sandboxRequest, verifyRuntimePolicy } from '../dist/policy.js';
import { validateFiles } from '../dist/profile.js';

const id = 'aaaaaaaa-1111-4111-8111-111111111111';
const group = { subscriptionId:id, resourceGroup:'r', sandboxGroup:'s' };
const identityResourceId = '/subscriptions/'+id+'/resourcegroups/r/providers/Microsoft.ManagedIdentity/userAssignedIdentities/mi';
const image = 'mcr.microsoft.com/devcontainers/dotnet:2-10.0-noble';
const git = {provider:'azureRepos',organization:'org',project:'proj',repository:'repo',access:'push',identityResourceId} as const;
const feed = {organization:'org',project:'proj',feed:'feed',projectId:id,feedId:id,identityResourceId};
const github = {provider:'github',organization:'org',repository:'repo',access:'read',secretId:'github-auth',secretKey:'GIT_BASIC'} as const;

test('the real .NET sample composes files, a container and public restore without replacing the default',async()=>{
    const root = fileURLToPath(new URL('../../../demos/dotnet/',import.meta.url));
    const sample = await loadProfile(join(root,'sandbox.json'));
    const dc = (await loadProfile(join(root,'.devcontainer/devcontainer.json'))).environment;
    assert.deepEqual(dc.devcontainer,sample.environment.devcontainer);
    assert.match(runtimeConfig(dc).image,/dotnet@sha256:/);
    assert.equal(runtimeConfig({}).user,'acadev');
    assert.match(runtimeConfig({}).image,/base@sha256:/);
    assert.ok(sample.files['Program.cs'] && sample.files['.devcontainer/devcontainer.json']);
    assert.equal(runtimeConfig(sample.environment).feeds[0],'https://api.nuget.org/v3/index.json');
    assert.deepEqual(sandboxRequest({},{network:'public'},{id}).sourcesRef?.diskImage,{id,isPublic:false});
});

test('select JSONC explicitly and reject ambiguous keys, escapes, extra uploads and unsafe links',async t=>{
    const tmp = await mkdtemp(join(tmpdir(),'remote-ahp-dc-'));
    t.after(()=>rm(tmp,{recursive:true,force:true}));
    const path=join(tmp,'devcontainer.json');
    await writeFile(path,'{ // a comment\n "image":"'+image+'", "remoteUser":"vscode", }');
    assert.equal(runtimeConfig((await loadProfile(path)).environment).user,'vscode');
    for (const input of ['{"image":"bad","im\\u0061ge":"'+image+'"}','{"__proto__":{}}','{}','[','{"image":"bad"}']) {
        await writeFile(path,input);
        await assert.rejects(loadProfile(path),/Invalid sandbox profile/);
    }
    const profile=join(tmp,'sandbox.json');
    if (process.platform!=='win32') await symlink(path,join(tmp,'linked'));
    for (const files of [['../a'],['/etc/file'],['.git/hooks'],['host.key'],['linked'],['a\\b'],['a','a']]) {
        await writeFile(profile,JSON.stringify({version:1,files}));
        await assert.rejects(loadProfile(profile));
    }
    assert.throws(()=>validateFiles({'A':Buffer.alloc(2),'a':Buffer.alloc(2)}));
    assert.throws(()=>validateFiles({'a/b':Buffer.alloc(2),'a':Buffer.alloc(2)}));
    assert.throws(()=>validateFiles({'huge':Buffer.alloc(1024*1024+1)}));
    for (const path of ['.ssh/config','.azure/accessTokens.json','.env.local','secret.pem']) {
        assert.throws(()=>validateFiles({[path]:Buffer.from('not uploaded')}));
    }
});

test('untrusted mount, lifecycle, environment and credential options cannot widen access',()=>{
    for (const props of [{mounts:['/']},{privileged:true},{remoteUser:'root'},{workspaceFolder:'/root'},
        {build:{dockerfile:'Dockerfile'}},{initializeCommand:'whoami'},{image:'evil.org/image:tag'}, {postCreateCommand:['bad\nvalue']},
        {containerEnv:{PATH:'other'}},{containerEnv:{DOTNET_NOLOGO:'a\nB=1'}},{features:{dangerous:{}}}]) {
        assert.throws(()=>validateEnvironment({devcontainer:{image,...props}} as Environment));
    }
    for (const env of [{diskImage:{id,name:'both'}},{diskImage:{id:'wrong'}},{git:{author:'developer'}},
        {git:{remote:{...git,repository:'../any'}}},{nuget:{azureArtifacts:{...feed,feed:'*'}}},
        {git:{remote:{...github,token:'never'}}},{copilot:{allowAllTools:true}},{model:{deployment:'abc/../'}},
        {model:{deployment:'test',maxOutputTokens:0}},{git:{agent:{name:'bad\nname',email:'a@b'}}}]) {
        assert.throws(()=>runtimeConfig(env as Environment));
    }
});

test('verified developer attribution stays independent of scoped managed identity and credential references',()=>{
    const caller={name:'Ada Dev',email:'ada@example.org'};
    const env:Environment={git:{author:'developer',remote:git},nuget:{azureArtifacts:feed,public:true},
        copilot:{effortLevel:'low'},model:{deployment:'team-model',displayName:'Team model',maxInputTokens:16000,maxOutputTokens:2000}};
    const config=runtimeConfig(env,caller);
    assert.deepEqual(config.author,caller);
    assert.equal(config.repository,'https://dev.azure.com/org/proj/_git/repo');
    assert.equal(config.feeds[1],'https://pkgs.dev.azure.com/org/proj/_packaging/feed/nuget/v3/index.json');
    assert.deepEqual(workloadIdentities(env),[identityResourceId,identityResourceId]);
    assert.ok(!JSON.stringify(config).includes(identityResourceId));
    const policy=runtimePolicy(undefined,env);
    verifyRuntimePolicy(policy,undefined,env);
    assert.equal(policy.rules?.length,6);
    assert.equal(policy.rules?.[2].match.path,'/org/proj/_git/repo/git-receive-pack');
    assert.equal(policy.rules?.[4].action?.headers?.[1].valueRef?.managedIdentityRef?.resource,'499b84ac-1321-427f-aa17-267ca6975798');
    assert.equal(policy.rules?.[5].match.path,'/org/'+id+'/_packaging/'+id+'/nuget/v3/*');
    policy.rules![4].match.path='*';
    assert.throws(()=>verifyRuntimePolicy(policy,undefined,env));
    const readOnly:Environment={git:{remote:github}};
    assert.equal(runtimeConfig(readOnly).repository,'https://github.com/org/repo.git');
    const read=runtimePolicy(undefined,readOnly);
    assert.equal(read.rules?.length,2);
    assert.equal(read.rules![0].action!.headers![1].valueRef!.secretRef!.secretKey,'GIT_BASIC');
    verifyRuntimePolicy(read,undefined,readOnly);
    read.rules![0].action!.headers![1].valueRef!.secretRef!.secretId='other';
    assert.throws(()=>verifyRuntimePolicy(read,undefined,readOnly));
});

test('Azure Artifacts delivery hosts are explicit and never get the feed identity',()=>{
    const configure = (host:string) => ({nuget:{azureArtifacts:{...feed,downloadHosts:[host]}}});
    for (const bad of ['*.blob.core.windows.net','evil.org','redirect.blob.core.windows.net.evil.org','pkgs.dev.azure.com']) {
        assert.throws(()=>validateEnvironment(configure(bad)));
    }
    const env = configure('builds.vsblob.vsassets.io');
    validateEnvironment(env);
    const policy = runtimePolicy(undefined,env);
    verifyRuntimePolicy(policy,undefined,env);
    const delivery = policy.rules!.at(-1)!;
    assert.equal(delivery.match.host,'builds.vsblob.vsassets.io');
    assert.deepEqual(delivery.match.methods,['GET','HEAD']);
    assert.ok(delivery.action!.headers!.every(h=>h.operation==='Remove' && !h.valueRef));
});

test('private ACR import uses a digest and managed identity on the group, never a registry password',async()=>{
    const disk={image:'example.azurecr.io/team/boot@sha256:'+'a'.repeat(64),name:'team',identityResourceId,vnetConnection:'build'};
    assert.deepEqual(acrDiskRequest(group,disk),{name:'team',customerVnetConnectionName:'build',source:{
        kind:'registry',imageUrl:disk.image,authentication:{identity:{type:'UserAssigned',identityResourceId}}}});
    assert.throws(()=>acrDiskRequest(group,{...disk,image:'example.azurecr.io/team/boot:latest'}));
    await assert.rejects(importAcrDisk({async getToken(){throw Error('sensitive');}},group,disk),/Disk import unconfirmed/);
});
