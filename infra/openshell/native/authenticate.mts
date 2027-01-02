// Guest only. Authenticate with the supervisor placeholder before admitting clients.
import { isDeepStrictEqual } from 'node:util';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { key } from '../identity.mts';
import { matchesSource, modelSource, type OpenAIModel } from '../../../packages/remote-ahp/dist/registration.js';

const channel = 'ahp-root://';

export function placeholder(env: NodeJS.ProcessEnv) {
    const value = env[key];
    if (!value || !/^openshell:resolve:env:s[a-f0-9]{64}_COPILOT_PROVIDER_API_KEY$/.test(value))
        throw Error('Guest authentication unavailable.');
    return value;
}

export async function authenticate(
    plan: OpenAIModel,
    port: number,
    env: NodeJS.ProcessEnv
) {
    const token = placeholder(env),
        secret = env.VSCODE_AGENT_HOST_CONNECTION_TOKEN;
    if (
        !secret ||
        !/^[a-f0-9]{64}$/.test(secret) ||
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535 ||
        env.VSCODE_AGENT_HOST_AHP_JSONL_LOGGING !== 'false'
    )
        throw Error('Guest authentication unavailable.');
    const expected = modelSource(plan);
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/?tkn=' + secret);
    const signal = AbortSignal.timeout(12000);
    let id = 0;
    function request(method: string, params: object) {
        const current = ++id;
        return new Promise<Record<string, any>>((resolve, reject) => {
            function end() {
                socket.removeEventListener('message', receive);
                socket.removeEventListener('close', fail);
                signal.removeEventListener('abort', fail);
            }
            function fail() {
                end();
                reject(Error());
            }
            function receive(event: MessageEvent) {
                try {
                    if (typeof event.data !== 'string' || event.data.includes(token)) return fail();
                    const reply = JSON.parse(event.data);
                    if (reply.method || reply.id !== current) return;
                    if (reply.jsonrpc !== '2.0' || reply.error || !reply.result || typeof reply.result !== 'object')
                        return fail();
                    end();
                    resolve(reply.result);
                } catch {
                    fail();
                }
            }
            if (signal.aborted || socket.readyState !== WebSocket.OPEN) return fail();
            socket.addEventListener('message', receive);
            signal.addEventListener('abort', fail, { once: true });
            socket.addEventListener('close', fail, { once: true });
            socket.send(JSON.stringify({ jsonrpc: '2.0', method, params, id: current }));
        });
    }
    try {
        await once(socket, 'open', { signal });
        const hello = await request('initialize', { channel, clientId: randomUUID(), protocolVersions: ['1.2.0'] });
        if (hello.protocolVersion !== '1.2.0') throw Error();
        const reply = await request('subscribe', { channel });
        if (!matchesSource(expected, (reply.snapshot?.state ?? reply.state ?? reply).modelSources)) throw Error();
        const result = await request('authenticate', {
            target: { kind: 'modelSource', modelSourceId: expected.modelSourceId },
            resource: plan.baseUrl,
            token
        });
        // AHP 1.2 returns an empty success object for modelSource. Explicit denials must never pass.
        if (!isDeepStrictEqual(result, {}) && !isDeepStrictEqual(result, { authenticated: true })) throw Error();
    } catch {
        throw Error('Guest model authentication failed.');
    } finally {
        socket.close();
    }
}
