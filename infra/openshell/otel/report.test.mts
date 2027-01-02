import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Writer } from 'protobufjs';
import { report } from './report.mts';

function log(uid:string, owner:string, time=1000) {
    const body = {time, metadata:{uid:randomUUID(),product:{name:'OpenShell Gateway'}},
        class_uid:6003, activity_id:1, status_id:1, api:{operation:'CreateSandbox'},
        resources:[{type:'sandbox',uid,name:'personal',tags:[{name:'owner-id',value:owner}]}]};
    return Buffer.from(Writer.create().uint32(10).fork().uint32(18).fork()
        .uint32(10).fork().uint32(10).string('openshell.ocsf').ldelim()
        .uint32(18).fork().uint32(9).fixed64(time*1e6).uint32(42).fork().uint32(10)
        .string(JSON.stringify(body)).ldelim().ldelim().ldelim().ldelim().finish());
}

function trace(uid:string, tokens:number) {
    const w=Writer.create().uint32(10).fork().uint32(10).fork();
    function field(tag:number,key:string,value:string) {
        w.uint32(tag).fork().uint32(10).string(key).uint32(18).fork().uint32(10).string(value).ldelim().ldelim();
    }
    field(10,'openshell.telemetry.source','agent');
    field(10,'openshell.sandbox.id',uid);
    w.ldelim().uint32(18).fork();
    for(const [i,op] of ['invoke_agent','chat'].entries()) {
        w.uint32(18).fork().uint32(10).bytes(Buffer.alloc(16,1)).uint32(18).bytes(Buffer.alloc(8,i+1))
            .uint32(42).string(op).uint32(57).fixed64(2e9).uint32(65).fixed64(3e9);
        field(74,'gen_ai.usage.input_tokens',String(tokens));
        field(74,'gen_ai.usage.output_tokens','2');
        field(74,'gen_ai.request.model','team-nano');
        w.ldelim();
    }
    return Buffer.from(w.ldelim().ldelim().finish());
}

test('two owners, three sandbox IDs and one deployment need only OTLP events and chat spans',()=>{
    const alice=randomUUID(),bob=randomUUID(),a=randomUUID(),b=randomUUID(),c=randomUUID();
    const creation=log(a,alice);
    const calls=report([creation,log(c,alice),log(b,bob),creation],
        [trace(a,10),trace(b,20),trace(c,30),trace(a,10)],'team-nano');
    assert.deepEqual(calls.map(row=>[row.owner,row.input,row.output,row.model]),
        [[alice,10,2,'team-nano'],[bob,20,2,'team-nano'],[alice,30,2,'team-nano']]);
    for (const events of [[],[creation,log(a,bob)],[log(a,alice,5000)]])
        assert.equal(report(events,[trace(a,10)])[0].owner,null);
    assert.throws(()=>report([creation],[trace(a,10),trace(a,11)]),/Conflicting/);
});
