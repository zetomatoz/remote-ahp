import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {deploy,plan} from './deploy.mts';

const settings=JSON.parse(readFileSync(new URL('./example.json',import.meta.url),'utf8'));
test('reject malformed deployment input before running any cloud commands',()=>{
    for(const key of Object.keys(settings).filter(k=>k!=='deployment')) {
        const missing={...settings};
        delete missing[key];
        assert.throws(()=>plan(missing));
    }
    for(const edit of [{suffix:'../escape'}, {location:'west us'}, {apiId:settings.clientId},
        {foundryGroup:'rg-ahp-team01'}, {deployment:'../x'}, {otel:'http://example.org'}, {tenant:randomUUID()},
        {secret:'arbitrary'}, {foundryAccount:'evil.invalid'}]) assert.throws(()=>plan({...settings,...edit}));
});

test('an existing group or an uncertain create cannot be reused or replayed',async()=>{
    const id=randomUUID(),tenantId=randomUUID(),operator=randomUUID();
    for(const exists of [true,false]){
        let writes=0;
        await assert.rejects(deploy(settings,'',(_,args)=>{
            if(args[0]==='account') return JSON.stringify({id,tenantId,environmentName:'AzureCloud',isDefault:true,user:{type:'user'},state:'Enabled'});
            if(args[0]==='ad') return operator;
            if(args[1]==='exists') return String(exists);
            if(args[1]==='check-name') return 'true';
            if(args[0]==='cognitiveservices') return 'Succeeded';
            writes++;
            throw Error('Uncertain create');
        },()=>{}));
        assert.equal(writes,exists ? 0 : 1);
    }
});

test('offline deployment renders the real private services before the single public route',async t=>{
    const dir=mkdtempSync(join(tmpdir(),'ahp-deploy-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const id=randomUUID(),tenantId=randomUUID(),operator=randomUUID(),uid=randomUUID();
    const target=plan(settings), host=target.host, managedGroup='MC_sample';
    const ip='192.0.2.5',objects:any[]=[],actions:string[]=[];
    const base='azure:///subscriptions/'+id+'/resourceGroups/'+managedGroup+'/providers/Microsoft.Compute/virtualMachineScaleSets/';
    const worker='aks-kata-12345678-vmss000000';
    const access=await deploy(settings,dir,(tool,args,input)=>{
        const cmd=args.join(' ');
        assert.ok(!cmd.includes('PRIVATE KEY'));
        actions.push(tool+' '+cmd);
        if(tool==='az'){
            if(args[0]==='account') return JSON.stringify({id,tenantId,environmentName:'AzureCloud',isDefault:true,user:{type:'user'},state:'Enabled'});
            if(args[0]==='ad') return operator;
            assert.ok(args.includes(id));
            if(args[1]==='exists') return 'false';
            if(args[1]==='check-name') return 'true';
            if(args[0]==='cognitiveservices') return 'Succeeded';
            if(args[0]==='deployment') return JSON.stringify(Object.fromEntries(Object.entries({
                ...target,managedGroup,inferenceClient:randomUUID(),
                issuer:'https://eastus2.oic.prod-aks.azure.com/'+tenantId+'/'+randomUUID()+'/'
            }).map(([k,value])=>[k,{value}])));
            if(args[1]==='repository') return 'sha256:'+'a'.repeat(64);
            return '';
        }
        if(tool==='curl') return ip+' 403';
        if(tool==='helm') assert.ok(cmd.includes('install openshell') && cmd.includes('--kube-context '+target.cluster));
        if(tool==='kubectl'){
            assert.ok(cmd.includes('--context '+target.cluster));
            if(cmd.includes('auth can-i')) return 'yes';
            if(cmd.includes('get nodes')) return JSON.stringify({items:[
                {metadata:{labels:{agentpool:'system'}},spec:{providerID:base+'system'}},
                {metadata:{name:worker,uid,labels:{agentpool:'kata','kubernetes.io/hostname':worker,
                    'remote-ahp.io/runtime-candidate':'kata-self-managed','kubernetes.io/arch':'amd64','kubernetes.io/os':'linux'}},
                spec:{providerID:base+'kata',taints:[{key:'remote-ahp.io/kata',value:'isolated',effect:'NoSchedule'}]},
                status:{nodeInfo:{osImage:'Ubuntu 24.04',containerRuntimeVersion:'containerd://2.3.7'},conditions:[{type:'Ready',status:'True'}]}}
            ]});
            if(cmd.includes('logs verify-guest')) return JSON.stringify({
                qualified:true,uid:1000,gid:1000,supplementary_groups:[1000],capabilities_zero:true,no_new_privileges:true,
                sandbox_dumpable:false,child_core_limit_zero:true,same_uid_self_protection:true,landlock_abi:7,landlock_allow_deny:true,
                seccomp_notification:true,seccomp_addfd_send:true,task_memory_copy:true,connected_send_fast_path:true,
                socket_virtualization:true,socket_loopback_confinement:true,dns_relay_bind:true,udp_dns_round_trip:true,
                tcp_dns_round_trip:true,tcp_allow_round_trip:true,tcp_deny_round_trip:true});
            if(cmd.includes('get configmap')) return randomUUID();
            if(cmd.includes('get service')) return ip;
            if(input) objects.push(...JSON.parse(input).items);
        }
        return '';
    },()=>{});
    assert.deepEqual(access,{tenant:tenantId,clientId:settings.clientId,apiId:settings.apiId,host});
    assert.equal(objects.at(-1).spec.type,'LoadBalancer');
    assert.equal(objects.filter(o=>o.spec?.type==='LoadBalancer').length,1);
    assert.equal(objects.filter(o=>o.kind==='Deployment' && o.metadata.name==='provisioner').length,1);
    assert.equal(objects.filter(o=>o.kind==='ConfigMap' && o.metadata.name==='binding').length,2);
    assert.equal(actions.filter(v=>v.includes('deployment group create')).length,1);
    assert.ok(actions.at(-1)?.endsWith('https://'+host+'/v1/me/sandbox'));
});
