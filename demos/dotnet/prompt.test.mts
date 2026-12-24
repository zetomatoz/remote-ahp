import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { sendPrompt, verifyReply, type Request } from './prompt.mts';

function fixture(outcome: string) {
    const events = new EventEmitter();
    let issued = 0;
    let session: string | undefined;
    let content = '';
    const chat = 'ahp-chat:/demo';
    const id = 'modelsource~12ab/test-model';
    const request: Request = async (method,params) => {
        if (method==='createSession') {
            assert.equal(params.provider,'copilotcli');
            assert.deepEqual(params.workingDirectories,['file:///workspace']);
            assert.deepEqual(params.config,{isolation:'folder'});
            session = params.channel;
            return {};
        }
        assert.equal(method,'subscribe');
        if (params.channel==='ahp-root://') return {agents:[{provider:'copilotcli',models:[{id}]}]};
        if (params.channel===session) return {defaultChat:chat};
        assert.equal(params.channel,chat);
        return {snapshot:{state:{turns:content ? [{responseParts:[{content}]}] : []}}};
    };
    const client = Object.assign(events, { OPEN:1, readyState:1, send(text:string) {
        const {method,params} = JSON.parse(text);
        assert.equal(method,'dispatchAction');
        assert.equal(params.channel,chat);
        const {turnId,message,type} = params.action;
        assert.equal(type,'chat/turnStarted');
        assert.deepEqual(message.model,{id});
        assert.match(message.text,/^Reply with exactly .*\nACA-[A-F0-9]{8}$/);
        issued++;
        content = outcome==='wrong' ? 'not the expected code' : message.text.slice(-12);
        const reply = (channel:string, type:string) => events.emit('message',Buffer.from(
            JSON.stringify({params:{channel,action:{type,turnId}}})));
        reply('another-channel','chat/error');
        if (outcome==='close') events.emit('close');
        else reply(chat,outcome.startsWith('chat/') ? outcome : 'chat/turnComplete');
    }}) as unknown as WebSocket;
    return {client,request,events,get issued(){return issued;}};
}

test('one Copilot CLI prompt and a read-only verification of the original chat', async () => {
    const turn = fixture('ok');
    const {client,request,events} = turn;
    const reply = await sendPrompt(client,request,AbortSignal.timeout(1000),'test-model');
    await verifyReply(request,reply);
    await assert.rejects(verifyReply(request,{...reply,expected:'different'}));
    assert.equal(turn.issued,1);
    assert.equal(events.listenerCount('message'),0);
});

test('reject errors, a wrong reply, tools and interrupted turns without a retry or approval', async () => {
    for (const outcome of ['wrong','chat/toolCallStart','chat/toolCallReady','chat/error','chat/turnCancelled','close']) {
        const turn = fixture(outcome);
        await assert.rejects(sendPrompt(turn.client,turn.request,AbortSignal.timeout(1000),'test-model'));
        assert.equal(turn.issued,1);
        assert.equal(turn.events.listenerCount('message'),0);
        assert.equal(turn.events.listenerCount('close'),0);
    }
    const turn = fixture('ok');
    await assert.rejects(sendPrompt(turn.client,turn.request,AbortSignal.abort(),'test-model'));
    await assert.rejects(sendPrompt(turn.client,turn.request,AbortSignal.timeout(1000),'different'));
    assert.equal(turn.issued,0);
});
