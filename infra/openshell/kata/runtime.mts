// Install the upstream Kata runtime once on the dedicated, tainted AKS node.
// The Kubernetes control plane never needs access to the host filesystem.
import { ok } from 'node:assert/strict';
import { runtime, uuid } from '../first-use.mts';
import { admission, bootstrapDigest } from './admission.mts';

const installer = 'kata-ahp';
const check = 'remote-ahp-check';
const work = 'remote-ahp-workloads';
const candidate = { 'remote-ahp.io/runtime-candidate': 'kata-self-managed', agentpool: 'kata',
    'kubernetes.io/arch': 'amd64', 'kubernetes.io/os': 'linux' };
const installed = { 'kata-deploy.katacontainers.io/ahp': 'true', 'katacontainers.io/kata-runtime': 'true' };
const taint = { effect: 'NoSchedule', key: 'remote-ahp.io/kata', operator: 'Equal', value: 'isolated' };
const privilege = 'pod-security.kubernetes.io/enforce';
const config = 'kata-deploy-custom-configs-ahp';
const image = 'quay.io/kata-containers/kata-deploy@sha256:25e0c5b87004e0567e65b43ed54c0e609730f385eb611e395570d2fd06fa7701';

export function prerequisites() {
    return [
        ...[installer, check, work].map(name => ({apiVersion: 'v1', kind: 'Namespace', metadata: {
            name, labels: {[privilege]: name === installer ? 'privileged' : 'restricted'}
        }})),
        {apiVersion:'v1', kind:'ConfigMap', immutable:true, metadata:{name:config, namespace:installer},
            data:{
                'custom-runtimes.list': runtime + ':clh-runtime-rs:::amd64\n',
                ['dropin-' + runtime + '.toml']:
                    '[hypervisor.clh]\ndefault_vcpus = 2\ndefault_memory = 4096\n[runtime]\ndisable_guest_seccomp = false\n'
            }},
        {apiVersion:'node.k8s.io/v1', kind:'RuntimeClass', metadata:{name:runtime,
            labels:{'openshell.ai/sandbox-attachable':'true'}}, handler:runtime,
            overhead:{podFixed:{cpu:'250m',memory:'130Mi'}},
            scheduling:{nodeSelector:{...candidate,...installed},tolerations:[taint]}},
        ...admission
    ];
}

export function selectWorker(nodes:any, managedGroup:string) {
    const pool=(name:string)=>nodes.items.find((n:any)=>n.metadata.labels.agentpool===name);
    const node=pool('kata');
    ok(nodes.items.length===2 && node && pool('system') && nodes.items.every((n:any)=>
        n.spec.providerID.toLowerCase().startsWith('azure://'+managedGroup.toLowerCase()+'/providers/microsoft.compute/')),
        'Unexpected cluster or node pool');
    const {metadata:{uid,name,labels,deletionTimestamp},status:{conditions,nodeInfo}}=node;
    ok(!deletionTimestamp && !node.spec.unschedulable && uuid.test(uid) &&
        /^aks-kata-[a-z0-9]+-vmss[a-z0-9]+$/.test(name) && labels['kubernetes.io/hostname']===name &&
        Object.entries(candidate).every(([k,v])=>labels[k]===v) &&
        /^Ubuntu 24\.04/.test(nodeInfo.osImage) && /^containerd:\/\/[\w.+-]+$/.test(nodeInfo.containerRuntimeVersion) &&
        conditions.some((c:any)=>c.type==='Ready'&&c.status==='True') &&
        node.spec.taints?.some((t:any)=>t.key===taint.key && t.value===taint.value && t.effect===taint.effect),
        'Kata requires a Ready Ubuntu 24.04 node in the isolated pool');
    ok(Object.keys(installed).every(k=>!(k in labels)), 'Existing runtime labels. Check the installation before proceeding.');
    return {name,uid,version:nodeInfo.containerRuntimeVersion} as {name:string;uid:string;version:string};
}

type Worker=ReturnType<typeof selectWorker>;
export const nodeLabels=({uid}:Worker)=>[
    {op:'test',path:'/metadata/uid',value:uid},
    ...Object.entries(installed).map(([key,value])=>({op:'add',path:'/metadata/labels/'+key.replace('/','~1'),value}))
];

export function install({name,uid,version}:Worker) {
    // Shared mount list from kata-deploy. Only the module loader needs a privileged container.
    const paths:[string,string,string?,string?,boolean?][]=[
        ['crio-conf','/etc/crio/'], ['containerd-conf','/etc/containerd/'],
        ['kata-install','/opt/kata-ahp','DirectoryOrCreate'], ['systemd-system','/etc/systemd/system','DirectoryOrCreate'],
        ['systemd-private','/run/systemd/private','Socket'], ['boot','/boot','','/boot',true],
        ['host-machine-id','/etc/machine-id','File','/host-machine-id',true],
        ['host-run-lock','/run/lock','DirectoryOrCreate','/host-run-lock'],
        ...['/usr/bin','/usr/sbin','/usr/local/bin','/usr/local/sbin','/bin','/sbin'].map(path=>
            ['host'+path.replaceAll('/','-'),path,'','/host-'+path.slice(1).replace('usr/local/', 'usr-local/'),true] as [string,string,string,string,boolean])
    ];
    const host=(name:string,path:string,type?:string)=>({name,hostPath:{path,...(type?{type}:{})}});
    const volumes=[{name:'tmp',emptyDir:{}},...paths.map(([n,p,t])=>host(n,p,t)),
        {name:'custom-configs',configMap:{name:config}},
        host('modules-load-d','/etc/modules-load.d','DirectoryOrCreate'),host('udev-rules-d','/etc/udev/rules.d','DirectoryOrCreate'),
        host('host-root','/','Directory'),host('kvm','/dev/kvm','CharDevice')];
    const env=[{name:'NODE_NAME',valueFrom:{fieldRef:{fieldPath:'spec.nodeName'}}},
        ...Object.entries({DAEMONSET_NAME:'kata-deploy-ahp',DEBUG:'false',INSTALLATION_PREFIX:'',MULTI_INSTALL_SUFFIX:'ahp',
            K8S_DISTRIBUTION:'k8s',CUSTOM_RUNTIMES_ENABLED:'true',CONTAINER_RUNTIME_VERSION:version}).map(([name,value])=>({name,value}))];
    function stage(name:string) {
        const privileged=name==='load-kernel-modules';
        const volumeMounts=[{name:'tmp',mountPath:'/tmp'},...paths.map(([name,path,,mountPath=path,readOnly=false])=>({name,mountPath,readOnly})),
            {name:'custom-configs',mountPath:'/custom-configs/',readOnly:true}];
        if(privileged) volumeMounts.push({name:'host-root',mountPath:'/host',readOnly:true},
            {name:'modules-load-d',mountPath:'/host-modules-load.d'});
        if(name==='host-check') volumeMounts.push({name:'kvm',mountPath:'/dev/kvm',readOnly:true});
        if(name==='artifacts') volumeMounts.push({name:'udev-rules-d',mountPath:'/host-udev-rules.d'});
        return {name,image,command:['/usr/bin/kata-deploy','install-stage-'+name],env,volumeMounts,
            securityContext:{privileged,readOnlyRootFilesystem:true}};
    }
    return {apiVersion:'batch/v1',kind:'Job',metadata:{namespace:installer,name:'install-kata',
        annotations:{'remote-ahp.io/observed-uid':uid}},spec:{backoffLimit:0,activeDeadlineSeconds:1800,template:{spec:{
            nodeSelector:{...candidate,'kubernetes.io/hostname':name},tolerations:[taint],volumes,
            restartPolicy:'Never',automountServiceAccountToken:false,
            initContainers:[stage('load-kernel-modules'),stage('host-check'),stage('artifacts')],containers:[stage('cri')]
        }}}};
}

export function probe({name}:Worker) {
    const size={cpu:'900m',memory:'4Gi'};
    return {apiVersion:'v1',kind:'Pod',metadata:{name:'verify-guest',namespace:check},spec:{
        nodeSelector:{'kubernetes.io/hostname':name},runtimeClassName:runtime,restartPolicy:'Never',activeDeadlineSeconds:180,
        automountServiceAccountToken:false,enableServiceLinks:false,shareProcessNamespace:false,
        dnsPolicy:'None',dnsConfig:{nameservers:['127.0.0.53'],options:[{name:'ndots',value:'5'},{name:'timeout',value:'2'},{name:'attempts',value:'2'}]},
        securityContext:{runAsUser:1000,runAsGroup:1000,runAsNonRoot:true,fsGroup:1000,supplementalGroupsPolicy:'Strict',
            seccompProfile:{type:'RuntimeDefault'},sysctls:[{name:'net.ipv4.ip_unprivileged_port_start',value:'0'}]},
        volumes:[{name:'tmp',emptyDir:{medium:'Memory',sizeLimit:'64Mi'}}],
        containers:[{name:'probe',image:'quay.io/ai-openshell/sandbox'+bootstrapDigest,command:['/openshell-sandbox','capability-probe'],
            resources:{limits:size,requests:size},volumeMounts:[{name:'tmp',mountPath:'/tmp'}],
            securityContext:{allowPrivilegeEscalation:false,readOnlyRootFilesystem:true,capabilities:{drop:['ALL']}}}]
    }};
}

export function verifyGuest(result:any) {
    ok(result.uid===1000 && result.gid===1000 && result.landlock_abi>=7 && result.sandbox_dumpable===false &&
        result.supplementary_groups?.length===1 && result.supplementary_groups[0]===1000 &&
        ['qualified','capabilities_zero','no_new_privileges','child_core_limit_zero','same_uid_self_protection',
            'landlock_allow_deny','seccomp_notification','seccomp_addfd_send','task_memory_copy','connected_send_fast_path',
            'socket_virtualization','socket_loopback_confinement','dns_relay_bind','udp_dns_round_trip','tcp_dns_round_trip',
            'tcp_allow_round_trip','tcp_deny_round_trip'].every(key=>result[key]===true),'Kata guest capability check failed');
}
