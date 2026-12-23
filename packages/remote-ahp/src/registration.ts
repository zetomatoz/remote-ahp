import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, type RawData } from 'ws';
import type { FoundryModel } from './target';

const channel = 'ahp-root://';
const protocol = '1.2.0';
const provider = 'copilotcli';
const modelSourceId = 'vscode.byok/copilotcli/customendpoint/ACA%20Foundry';

function action(account: string, options?: FoundryModel) {
    const endpoint = {
        type: 'openai', wireApi: 'responses',
        baseUrl: `https://${account}.services.ai.azure.com/openai/v1`
    };
    const model = {
        id: options?.deployment ?? 'gpt-5-nano', name: options?.displayName ?? options?.deployment ?? 'ACA private nano',
        toolCalling: true, maxInputTokens: options?.maxInputTokens ?? 120000, maxOutputTokens: options?.maxOutputTokens ?? 4096, endpoint
    };
    return {
        type: 'root/modelSourceRegisterRequested', provider, modelSourceId,
        displayName: 'ACA Foundry', retention: 'contributingClient',
        registration: {
            format: 'code.visualstudio.com/byok-endpoints@1',
            definition: { requiresCredential: false, models: [model] }
        }
    };
}

// Only the dedicated contributor socket speaks AHP on behalf of the bridge.
export async function register(socket: WebSocket, account: string, lifetime: AbortSignal, model?: FoundryModel) {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(45000)]);
    let sequence = 0;
    function request(method: string, params: object) {
        const id = ++sequence;
        return new Promise<Record<string, any>>((resolve, reject) => {
            function cleanup() {
                socket.off('message', receive);
                socket.off('close', fail);
                signal.removeEventListener('abort', fail);
            }
            function fail() { cleanup(); reject(Error('Registration failed.')); }
            function receive(data: RawData, binary: boolean) {
                try {
                    const reply = JSON.parse(data.toString());
                    if (binary || reply.jsonrpc !== '2.0') return fail();
                    if (reply.method || String(reply.id) !== String(id)) return;
                    if (reply.error || !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) return fail();
                    cleanup();
                    resolve(reply.result);
                } catch { fail(); }
            }
            if (signal.aborted || socket.readyState !== WebSocket.OPEN) return fail();
            signal.addEventListener('abort', fail, { once: true });
            socket.once('close', fail);
            socket.on('message', receive);
            socket.send(JSON.stringify({ jsonrpc: '2.0', method, id, params }));
        });
    }
    async function state() {
        const reply = await request('subscribe', { channel });
        const value = 'snapshot' in reply ? reply.snapshot.state : 'state' in reply ? reply.state : reply;
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            ('modelSources' in value && !Array.isArray(value.modelSources))) throw Error();
        return value;
    }
    socket.resume();
    const hello = await request('initialize', { channel, clientId: randomUUID(), protocolVersions: [protocol] });
    if (hello.protocolVersion !== protocol) throw Error();
    const contribution = action(account, model);
    const deployment = contribution.registration.definition.models[0].id;
    // A previous contributor can still be draining after disconnect. Rejoin only
    // our exact registration. A matching display name or source ID is insufficient.
    function matches(sources: Record<string, unknown>[] = []) {
        const [source] = sources;
        return sources.length === 1 && source?.id === modelSourceId && source.provider === provider &&
            source.displayName === contribution.displayName &&
            isDeepStrictEqual(source.registration, contribution.registration);
    }
    const existing = (await state()).modelSources;
    if (existing?.length && !matches(existing)) throw Error();
    socket.send(JSON.stringify({
        jsonrpc: '2.0', method: 'dispatchAction', params: { channel, clientSeq: 1, action: contribution }
    }));
    while (true) {
        const snapshot = await state();
        const agents: { provider: string; models?: { id: string }[] }[] = snapshot.agents ?? [];
        const models = agents.filter(a => a.provider === provider).flatMap(a => a.models ?? []);
        if (snapshot.modelSources?.length && !matches(snapshot.modelSources)) throw Error();
        if (matches(snapshot.modelSources) &&
            models.filter(m => /^modelsource~[a-f0-9]+\/(.+)$/.exec(m.id)?.[1] === deployment).length === 1) return;
        await delay(500, undefined, { signal });
    }
}
