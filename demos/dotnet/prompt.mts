// Explicit demo-only model check. Never approve tools, retry a turn or log arbitrary chat text.
import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';

export type Request = (method: string, params: {channel: string, [key:string]:unknown}) => Promise<any>;
export interface ChatCheck { session: string; chat: string; expected: string }

async function state(request: Request, channel: string) {
    const reply = await request('subscribe', {channel});
    return reply.snapshot?.state ?? reply.state ?? reply;
}

export async function verifyReply(request: Request, check: ChatCheck) {
    const session = await state(request,check.session);
    if (session.defaultChat !== check.chat) throw Error('Chat changed');
    const chat = await state(request,check.chat);
    const parts: {content?: unknown; toolCall?: unknown}[] = chat.turns?.at(-1)?.responseParts ?? [];
    const text = parts.at(-1)?.content;
    if (chat.turns?.length !== 1 || parts.some(part => part.toolCall) ||
        typeof text !== 'string' || text.trim() !== check.expected) throw Error('Unexpected response');
}

export async function sendPrompt(client: WebSocket, request: Request, signal: AbortSignal, deployment: string) {
    const provider = 'copilotcli';
    const root = await state(request, 'ahp-root://');
    const models: {id: string}[] = root.agents.filter((a:{provider:string}) => a.provider === provider)
        .flatMap((a:{models?: unknown[]}) => a.models ?? []);
    const matches = models.filter(m => /^modelsource~[a-f0-9]+\/(.+)$/.exec(m.id)?.[1] === deployment);
    if (matches.length !== 1) throw Error('Model missing or ambiguous');
    const session = 'ahp-session:/' + randomUUID();
    await request('createSession', { channel:session, provider, config:{ isolation:'folder' }, workingDirectories:['file:///workspace'] });
    const chat = (await state(request,session)).defaultChat;
    if (typeof chat !== 'string' || !chat || (await state(request,chat)).turns?.length) throw Error('Expected a new chat');
    const turnId = randomUUID();
    const expected = 'ACA-' + randomUUID().slice(0,8).toUpperCase();
    const text = 'Reply with exactly the single line below. Omit labels, quotes and Markdown. Do not use tools, files or commands.\n' + expected;
    await new Promise<void>((resolve, reject) => {
        function done(success: boolean) {
            signal.removeEventListener('abort', fail);
            client.off('close', fail);
            client.off('message', receive);
            if (success) resolve();
            else reject(Error('Model turn failed'));
        }
        function fail() { done(false); }
        function receive(data: RawData) {
            try {
                const {params} = JSON.parse(data.toString());
                const action = params?.action;
                if (params?.channel !== chat || action?.turnId !== turnId) return;
                if (action.type === 'chat/turnComplete') return done(true);
                if (action.type.startsWith('chat/toolCall') || ['chat/error','chat/turnCancelled'].includes(action.type)) fail();
            } catch { fail(); }
        }
        if (signal.aborted || client.readyState !== client.OPEN) return fail();
        signal.addEventListener('abort',fail,{once:true});
        client.once('close',fail);
        client.on('message',receive);
        client.send(JSON.stringify({
            jsonrpc:'2.0', method:'dispatchAction', params:{ channel:chat,clientSeq:1,action:{
                type:'chat/turnStarted',turnId,startedAt:new Date().toISOString(),
                message:{ text,origin:{kind:'user'},model:{id:matches[0].id} }
            }}
        }), err => { if (err) fail(); });
    });
    const check = {session,chat,expected};
    await verifyReply(request,check);
    return check;
}
