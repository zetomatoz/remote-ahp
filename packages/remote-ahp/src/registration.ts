import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, type RawData } from 'ws';
import type { FoundryModel } from './target';

const channel = 'ahp-root://';
const protocol = '1.2.0';
const provider = 'copilotcli';
const prefix = 'vscode.byok/copilotcli/customendpoint/';

export type OpenAIModel = Readonly<{
    profileId: string; revision: string; modelId: string; baseUrl: string; wireApi: 'responses';
}>;

export function modelSource(plan: OpenAIModel) {
    const { profileId, revision, modelId, baseUrl, wireApi } = plan;
    if (Object.keys(plan).sort().join() !== 'baseUrl,modelId,profileId,revision,wireApi' || wireApi !== 'responses' ||
        ![profileId, revision, modelId].every(id => typeof id === 'string' &&
            /^[A-Za-z0-9](?:[\w.-]{0,62}[A-Za-z0-9])?$/.test(id) && !id.includes('..')) ||
        typeof baseUrl !== 'string' || baseUrl.length > 280 ||
        !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/openai\/v1$/.test(baseUrl))
        throw Error('Invalid model.');
    const name = 'Remote AHP ' + profileId + ' ' + revision;
    const model = {
        id: modelId, name: modelId, toolCalling: true, maxInputTokens: 120000, maxOutputTokens: 4096,
        maxContextWindowTokens: 124096, endpoint: { type: 'openai', wireApi, baseUrl }
    };
    return source(name, model, true);
}

function source<T extends { id: string }>(name: string, model: T, requiresCredential: boolean) {
    return {
        type: 'root/modelSourceRegisterRequested', provider, modelSourceId: prefix + encodeURIComponent(name),
        displayName: name, retention: 'contributingClient',
        registration: { format: 'code.visualstudio.com/byok-endpoints@1', definition: { requiresCredential, models: [model] } }
    };
}

function action(account: string, options?: FoundryModel) {
    const endpoint = {
        type: 'openai', wireApi: 'responses',
        baseUrl: `https://${account}.services.ai.azure.com/openai/v1`
    };
    const model = {
        id: options?.deployment ?? 'gpt-5-nano', name: options?.displayName ?? options?.deployment ?? 'ACA private nano',
        toolCalling: true, maxInputTokens: options?.maxInputTokens ?? 120000, maxOutputTokens: options?.maxOutputTokens ?? 4096, endpoint
    };
    return source('ACA Foundry', model, false);
}

// Only the dedicated contributor socket speaks AHP on behalf of the bridge.
export async function register(socket: WebSocket, account: string, lifetime: AbortSignal, model?: FoundryModel) {
    await contribute(socket, action(account, model), lifetime);
}

type Source = ReturnType<typeof modelSource> | ReturnType<typeof action>;

/** A second source, even with the same model name, is a configuration conflict. */
export function matchesSource(expected: Source, sources: Record<string, unknown>[] = []) {
    const [source] = sources;
    return sources.length === 1 && source?.id === expected.modelSourceId && source.provider === provider &&
        source.displayName === expected.displayName && isDeepStrictEqual(source.registration, expected.registration);
}

/** A credentialed contributor waits for a separate guest-local authenticator to finish. */
export async function registerModel(socket: WebSocket, model: OpenAIModel, lifetime: AbortSignal,
    authenticate: (signal: AbortSignal) => Promise<void>) {
    if (typeof authenticate !== 'function') throw Error('Missing model authenticator.');
    await contribute(socket, modelSource(model), lifetime, authenticate);
}

async function contribute(socket: WebSocket, contribution: Source, lifetime: AbortSignal,
    authenticate?: (signal: AbortSignal) => Promise<void>) {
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
    const deployment = contribution.registration.definition.models[0].id;
    const existing = (await state()).modelSources;
    if (existing?.length && !matchesSource(contribution, existing)) throw Error();
    socket.send(JSON.stringify({
        jsonrpc: '2.0', method: 'dispatchAction', params: { channel, clientSeq: 1, action: contribution }
    }));
    function advertised(snapshot: Record<string, any>) {
        const agents: { provider: string; models?: { id: string }[] }[] = snapshot.agents ?? [];
        const models = agents.filter(a => a.provider === provider).flatMap(a => a.models ?? []);
        return models.filter(m => /^modelsource~[a-f0-9]+\/(.+)$/.exec(m.id)?.[1] === deployment).length === 1;
    }
    while (true) {
        const snapshot = await state();
        if (!matchesSource(contribution, snapshot.modelSources)) {
            if (snapshot.modelSources?.length) throw Error();
        } else if (authenticate) {
            await authenticate(signal);
            signal.throwIfAborted();
            authenticate = undefined;
            continue;
        } else if (advertised(snapshot)) return;
        await delay(500, undefined, { signal });
    }
}
