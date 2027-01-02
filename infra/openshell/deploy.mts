// Fresh deployment only. No implicit Azure writes, reuse, teardown or retries of mutating operations.
import { ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { accountName, defaultDeployment, uuid, validateAccess, validateDeployment } from './identity.mts';
import { commit, stageAgentImage } from './native/agent-image.mts';
import { checkOtel, connector, fleet, generate, secrets, system } from './azure/auth.mts';
import { initial, nodeDigest, publicEdge, services } from './azure/manifest.mts';
import { install, nodeLabels, prerequisites, probe, selectWorker, verifyGuest } from './kata/runtime.mts';

const chart = '3c7abd546403c3626d426e9bdbb42393c2a54be0b17fc778bf381c8f7a0b9c73';
const controller = '725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96';
const azure = join(import.meta.dirname, 'azure');
type Settings = {
    suffix:string; location:string; apiId:string; clientId:string;
    foundryGroup:string; foundryAccount:string; deployment?:string; otel:string;
};
export function plan(settings:Settings) {
    const { suffix,location,apiId,clientId,foundryGroup,foundryAccount,deployment=defaultDeployment,otel } = settings;
    ok(Object.keys(settings).every(k=>['suffix','location','apiId','clientId','foundryGroup','foundryAccount','deployment','otel'].includes(k)) &&
        [suffix,location,apiId,clientId,foundryGroup,foundryAccount,deployment,otel].every(v=>typeof v==='string'), 'Unexpected deployment option');
    ok(/^[a-z0-9]{6,12}$/.test(suffix) && /^[a-z][a-z0-9]{1,30}$/.test(location) &&
        /^[A-Za-z0-9_][-A-Za-z0-9._()]{0,89}$/.test(foundryGroup) && accountName.test(foundryAccount) &&
        uuid.test(apiId) && uuid.test(clientId) && clientId!==apiId, 'Invalid deployment settings');
    validateDeployment(deployment);
    checkOtel(otel);
    const cluster='ahp-'+suffix, group='rg-'+cluster;
    ok(group!==foundryGroup.toLowerCase());
    return {group,cluster,registry:'ahp'+suffix,host:cluster+'.'+location+'.cloudapp.azure.com',deployment};
}

type Run=(tool:string,args:string[],input?:string)=>string;
function command(tool:string,args:string[],input?:string) {
    return execFileSync(tool,args,{input,encoding:'utf8',stdio:'pipe',timeout:3600000,maxBuffer:16*1024*1024}).trim();
}

// Do not retry writes, including an uncertain release, installer or namespace creation.
async function wait(check:()=>boolean,attempts=60) {
    for(let i=0;i<attempts;i++){
        try { if(check()) return; } catch { /* Reads may fail during propagation. */ }
        await sleep(5000);
    }
    throw Error('Readiness timeout');
}

export async function prepare(dir:string,run:Run) {
    function download(name:string,url:string,digest?:string) {
        const file=join(dir,name);
        run('curl',['-qfsSL','--proto','=https','--proto-redir','=https','--max-time','600','-o',file,url]);
        if(digest) ok(createHash('sha256').update(readFileSync(file)).digest('hex')===digest);
        return file;
    }
    download('chart.tgz','https://quay.io/v2/ai-openshell/charts/openshell/blobs/sha256:'+chart,chart);
    download('controller.yaml','https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml',controller);
    const server=download('server.tgz','https://update.code.visualstudio.com/commit:'+commit+'/server-linux-x64/stable');
    await stageAgentImage(server,nodeDigest,join(dir,'image'));
}

export async function deploy(settings:Settings,dir:string,run:Run,log:(message:string)=>void) {
    const {group,cluster,registry,host,deployment}=plan(settings);
    const {apiId,clientId,suffix,location,foundryGroup,foundryAccount,otel}=settings;
    const account=()=>JSON.parse(run('az',['account','show','--output','json']));
    const user=()=>run('az',['ad','signed-in-user','show','--query','id','-o','tsv']);
    const a=account(), operatorId=user(), sub=a.id,tenant=a.tenantId;
    const access={host,tenant,clientId,apiId};
    validateAccess(access);
    ok(a.environmentName==='AzureCloud' && a.user.type==='user' && a.isDefault && a.state==='Enabled' &&
        uuid.test(sub) && uuid.test(operatorId));
    const az=(...args:string[])=>run('az',[...args,'--only-show-errors','--subscription',sub]);
    log('Checking subscription '+sub+' and the existing Foundry deployment');
    ok(az('group','exists','-n',group,'-o','tsv')==='false');
    ok(az('acr','check-name','-n',registry,'--query','nameAvailable','-o','tsv').toLowerCase()==='true');
    ok(az('cognitiveservices','account','deployment','show','-g',foundryGroup,'-n',foundryAccount,'--deployment-name',
        deployment,'--query','properties.provisioningState','-o','tsv')==='Succeeded');
    ok(account().id===sub && user()===operatorId);
    log('Creating '+group+' and deploying AKS, the image registry and inference identity');
    az('group','create','-n',group,'-l',location,'--tags','application=remote-ahp','-o','none');
    const outputs=JSON.parse(az('deployment','group','create','-g',group,'--name','openshell',
        '--template-file',join(azure,'cluster.bicep'),'--parameters','suffix='+suffix,'operatorId='+operatorId,
        'foundryGroup='+foundryGroup,'foundryAccount='+foundryAccount,'--query','properties.outputs','-o','json'));
    const value=(key:string):string=>outputs[key].value;
    ok(value('cluster')===cluster && value('host')===host && value('registry')===registry && uuid.test(value('inferenceClient')));
    const managedGroup='/subscriptions/'+sub+'/resourceGroups/'+value('managedGroup');
    const keys=[randomBytes(4).toString('hex'),randomBytes(4).toString('hex')];
    const auth=join(dir,'auth');
    generate(auth,value('issuer'),tenant,keys,otel);
    log('Building the pinned Agent Host image with Azure Container Registry');
    const tag='remote-ahp:'+randomUUID();
    az('acr','build','--registry',registry,'--platform','linux/amd64','--image',tag,'--no-logs',join(dir,'image'));
    const digest=az('acr','repository','show','-n',registry,'--image',tag,'--query','digest','-o','tsv');
    ok(/^sha256:[a-f0-9]{64}$/.test(digest));
    const config={...access,keys,foundry:foundryAccount,deployment,inferenceClient:value('inferenceClient'),
        image:registry+'.azurecr.io/remote-ahp@'+digest};
    log('Verifying AKS access and the dedicated Kata worker');
    const file=join(dir,'kubeconfig');
    az('aks','get-credentials','-g',group,'-n',cluster,'--file',file,'--context',cluster,'--format','exec');
    run('kubelogin',['convert-kubeconfig','--kubeconfig',file,'-l','azurecli']);
    const context=['--kubeconfig',file,'--context',cluster,'--cache-dir',join(dir,'cache')];
    const k=(...args:string[])=>run('kubectl',[...context,...args]);
    const create=(items:object[])=>run('kubectl',[...context,'create','-f','-'],JSON.stringify({apiVersion:'v1',kind:'List',items}));
    const rollout=(ns:string,name:string)=>k('-n',ns,'rollout','status','deployment/'+name,'--timeout=300s');
    await wait(()=>k('auth','can-i','create','namespaces')==='yes');
    k('wait','--for=condition=Ready','nodes','--all','--timeout=300s');
    const worker=()=>selectWorker(JSON.parse(k('get','nodes','-o','json')),managedGroup);
    const node=worker();
    create([...prerequisites(), ...initial(tenant,keys)]);
    log('Installing Kata and checking isolation with the stock OpenShell capability probe');
    const job=install(node);
    ok(worker().uid===node.uid);
    create([job]);
    k('-n',job.metadata.namespace,'wait','--for=condition=complete','job/'+job.metadata.name,'--timeout=1800s');
    ok(worker().uid===node.uid);
    k('patch','node',node.name,'--type=json','-p',JSON.stringify(nodeLabels(node)));
    const test=probe(node);
    create([test]);
    const guest=['-n',test.metadata.namespace];
    k(...guest,'wait','--for=jsonpath={.status.phase}=Succeeded','pod/'+test.metadata.name,'--timeout=240s');
    verifyGuest(JSON.parse(k(...guest,'logs',test.metadata.name).split('\n').at(-1)!));
    log('Installing agent-sandbox and stock OpenShell');
    k('apply','--server-side','-f',join(dir,'controller.yaml'));
    k('wait','--for=condition=Established','crd/sandboxes.agents.x-k8s.io','--timeout=120s');
    rollout('agent-sandbox-system','agent-sandbox-controller');
    create(secrets(auth,keys));
    run('helm',['install','openshell',join(dir,'chart.tgz'),'--namespace',system,'--kubeconfig',file,
        '--kube-context',cluster,'-f',join(azure,'values.yaml'),'-f',join(auth,'auth-values.yaml'),'--wait','--timeout','10m']);
    log('Starting private provisioning and workspace access');
    const uid=(ns:string,name:string)=>k('-n',ns,'get','configmap',name,'-o','jsonpath={.metadata.uid}');
    create(services(config,auth,uid(fleet,'claims'),keys.map(key=>uid(connector(key),'binding'))));
    rollout(fleet,'provisioner');
    rollout(fleet,'intake');
    for(const key of keys) rollout(connector(key),'gateway');
    const edge=publicEdge(config,auth);
    const service=edge.pop()!;
    ok(service.kind==='Service');
    create(edge);
    rollout('ahp-edge','gateway');
    log('Publishing the developer endpoint and waiting for TLS and access denial');
    create([service]);
    const ip=()=>k('-n','ahp-edge','get','service','gateway','-o','jsonpath={.status.loadBalancer.ingress[0].ip}');
    await wait(()=>!!ip());
    const expectedIp=ip();
    await wait(()=>run('curl',['-q','--proto','=https','--max-time','10','--silent','--output','/dev/null',
        '--write-out','%{remote_ip} %{http_code}','https://'+host+'/v1/me/sandbox'])===expectedIp+' 403',90);
    return access;
}

if(import.meta.main) {
    const [file,action,...extra]=process.argv.slice(2);
    let stage='Checking settings';
    const log=(msg:string)=>{stage=msg;console.error(msg);};
    process.umask(0o077);
    const dir=mkdtempSync(join(tmpdir(),'remote-ahp-'));
    try {
        ok(file && (!action || action==='--apply') && !extra.length && process.versions.node.startsWith('24.') &&
            process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0');
        const settings=JSON.parse(readFileSync(file,'utf8'));
        const target=plan(settings);
        if (!action) {
            console.log(JSON.stringify({...target,foundryGroup:settings.foundryGroup,foundryAccount:settings.foundryAccount,
                nodes:2,personalSlots:2,publicHttps:true},null,2));
            console.error('Preview only. --apply creates billable resources and grants OpenAI User on the selected account.');
        } else {
            log('Checking local tools and verifying release artifacts');
            command('kubectl',['version','--client']);
            command('kubelogin',['--version']);
            command('helm',['version','--short']);
            ok(command('openssl',['version']).startsWith('OpenSSL 3.'));
            command('az',['bicep','build','--file',join(azure,'cluster.bicep'),'--stdout']);
            await prepare(dir,command);
            console.log(JSON.stringify(await deploy(settings,dir,command,log),null,2));
        }
    } catch {
        console.error('Stopped while '+stage.toLowerCase()+'. Inspect any existing deployment and role assignment before retrying.');
        process.exitCode=1;
    } finally { rmSync(dir,{recursive:true,force:true}); }
}
