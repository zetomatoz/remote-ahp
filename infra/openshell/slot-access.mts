import {createHash} from 'node:crypto';

// OpenShell v0.1.15 shared-mode kube_resource_name, with this chart's fixed
// gateway ID. Use the same 80-bit DNS digest for the pod GET and its RBAC grant.
export function directPod(workspace:string,name:string){
    const digest=createHash('sha256').update(['kubernetes-shared-sandbox-v1','openshell',workspace,name].join('\0')).digest();
    const bits=Array.from(digest.subarray(0,10),byte=>byte.toString(2).padStart(8,'0')).join('');
    return 'os-sbx-v1-'+bits.replace(/[01]{5}/g,group=>'abcdefghijklmnopqrstuvwxyz234567'[Number.parseInt(group,2)]);
}
