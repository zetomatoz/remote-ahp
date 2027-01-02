import test from 'node:test';
import assert from 'node:assert/strict';
import {runtime} from '../identity.mts';
import {admission} from './admission.mts';
import {prerequisites, install, probe, selectWorker, nodeLabels, verifyGuest} from './runtime.mts';

const group='/subscriptions/example/resourceGroups/mc_sample';
function nodes(){
    const name='aks-kata-12345678-vmss000000';
    const providerID='azure://'+group+'/providers/Microsoft.Compute/virtualMachineScaleSets/';
    return {items:[
        {metadata:{labels:{agentpool:'system'}},spec:{providerID:providerID+'system'}},
        {metadata:{name,uid:'60000000-0000-0000-0000-000000000001',labels:{
            'kubernetes.io/hostname':name,'kubernetes.io/arch':'amd64','kubernetes.io/os':'linux',
            'remote-ahp.io/runtime-candidate':'kata-self-managed',agentpool:'kata'}},
        spec:{providerID:providerID+'kata',taints:[{key:'remote-ahp.io/kata',value:'isolated',effect:'NoSchedule'}]},
        status:{conditions:[{type:'Ready',status:'True'}],nodeInfo:{osImage:'Ubuntu 24.04.4 LTS',containerRuntimeVersion:'containerd://2.3.7-6'}}}
    ]};
}

test('the pinned Kata installer only targets its tainted worker and never retries a failed install',()=>{
    const worker=selectWorker(nodes(),group), job=install(worker);
    assert.equal(job.spec.backoffLimit,0);
    const p=job.spec.template.spec;
    assert.equal(p.automountServiceAccountToken,false);
    assert.equal(p.nodeSelector['kubernetes.io/hostname'],worker.name);
    assert.deepEqual([...p.initContainers,...p.containers].map(c=>c.securityContext.privileged),[true,false,false,false]);
    const klass:any=prerequisites().find(o=>o.kind==='RuntimeClass');
    assert.equal(klass.metadata.labels['openshell.ai/sandbox-attachable'],'true');
    assert.equal(probe(worker).spec.runtimeClassName,klass.handler);
    assert.equal(nodeLabels(worker)[0].value,worker.uid);
    assert.throws(()=>selectWorker(nodes(),group+'-other'));
    for(const edit of [(n:any)=>n.spec.taints=[],(n:any)=>n.metadata.labels['katacontainers.io/kata-runtime']='true',
        (n:any)=>n.status.nodeInfo.osImage='Azure Linux',(n:any)=>n.status.conditions=[]]){
        const sample=nodes();edit(sample.items[1]);assert.throws(()=>selectWorker(sample,group));
    }
    assert.throws(()=>verifyGuest({qualified:true,uid:1000,gid:1000,landlock_abi:7}));
});

test('only the guest namespace gets the fail-closed, read-only root and scratch policies', () => {
    const namespace = 'remote-ahp-workloads';
    const ns:any = prerequisites().find((i: any) => i.metadata.name === namespace);
    assert.equal(ns!.metadata.labels['pod-security.kubernetes.io/enforce'], 'restricted');
    const items:any[] = admission;
    assert.equal(items.length, 4);
    for (const doc of items) {
        const constraints = doc.spec.matchConstraints ?? doc.spec.matchResources;
        assert.deepEqual(constraints.namespaceSelector.matchLabels, { 'kubernetes.io/metadata.name': namespace });
        if (doc.kind.endsWith('Binding')) {
            assert.equal(doc.spec.policyName, items.find((i: any) => i.kind + 'Binding' === doc.kind).metadata.name);
        } else assert.equal(doc.spec.failurePolicy, 'Fail');
    }
    const [validation, binding, mutation] = items;
    assert.deepEqual(binding.spec.validationActions, ['Deny']);
    assert.deepEqual(validation.spec.matchConstraints.resourceRules[0].operations, ['CREATE', 'UPDATE']);
    const rules = validation.spec.validations.map((v: any) => v.expression).join('\n');
    for (const guard of [runtime, '!object.spec.automountServiceAccountToken', '!has(v.projected)',
        '!has(c.envFrom)', '!has(e.valueFrom)', 'readOnlyRootFilesystem', 'openshell-sandbox-bootstrap',
        'remote-ahp-tmp', '256Mi', 'subPathExpr', 'ephemeralContainers']) {
        assert.ok(rules.includes(guard), guard);
    }
    assert.deepEqual(mutation.spec.matchConstraints.resourceRules[0].operations, ['CREATE']);
    const patch = mutation.spec.mutations[0].applyConfiguration.expression;
    for (const field of ['readOnlyRootFilesystem: true', "mountPath: '/tmp'", "medium: 'Memory'", "sizeLimit: '256Mi'"]) {
        assert.ok(patch.includes(field), field);
    }
});

test('only the gateway can launch a stock dedicated supervisor next to a guest', () => {
    const [validator, , mutator]:any[] = admission;
    assert.deepEqual(mutator.spec.matchConstraints.objectSelector.matchLabels,
        { 'openshell.ai/boundary-role': 'workload' });
    const [role, finalizer] = validator.spec.variables;
    assert.match(role.expression, /boundary-role'\] == 'supervisor'/);
    assert.match(finalizer.expression, /object.spec == oldObject.spec/);
    assert.match(finalizer.expression, /f != 'foregroundDeletion'/);
    const [launch, volumes, ...guest] = validator.spec.validations;
    assert.match(launch.expression, /system:serviceaccount:remote-ahp-system:openshell/);
    assert.match(launch.expression, /!has\(object.spec.runtimeClassName\)/);
    assert.match(launch.expression, /@sha256:[0-9a-f]{64}/);
    assert.match(volumes.expression, /serviceAccountToken.audience == 'openshell-gateway'/);
    assert.match(volumes.expression, /key == 'ca.crt'/);
    assert.ok(guest.every((v: any) => v.expression.startsWith('variables.supervisor || (')));
});
