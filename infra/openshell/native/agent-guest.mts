// Keep the contributor and authenticator inside the sandbox. Only the
// authenticator sends the placeholder, and only to the loopback Agent Host.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { registerModel } from '../../../packages/remote-ahp/dist/registration.js';
import { authenticate, placeholder } from './authenticate.mts';
import { key, provider, accountName, validateDeployment, defaultDeployment } from '../identity.mts';
import { answerHostPings } from './heartbeat.mts';

const ca = '/run/openshell-supervisor-ca/material/ca-bundle.crt';
const port = 8080;
type Launch = { dir: string; cwd: string; home: string; modelId: string; baseUrl: string };

export function productionLaunch(args: string[]): Launch {
    const [account, modelId = defaultDeployment] = args;
    validateDeployment(modelId);
    if (args.length > 2 || !account || !accountName.test(account)) throw Error('Invalid account');
    return {
        dir: '/opt/remote-ahp/server', cwd: '/sandbox/workspace', home: '/sandbox/home',
        modelId, baseUrl: 'https://' + account + '.openai.azure.com/openai/v1'
    };
}

export function agentEnvironment({ dir, home }: Launch, token: string, env: NodeJS.ProcessEnv) {
    const { OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_PROTOCOL } = env;
    if (!/^[a-f0-9]{64}$/.test(token) ||
        OTEL_EXPORTER_OTLP_ENDPOINT !== 'http://192.0.0.8:4318' || OTEL_EXPORTER_OTLP_PROTOCOL !== 'http/protobuf')
        throw Error('Invalid guest settings');
    return {
        VSCODE_AGENT_HOST_CONNECTION_TOKEN: token,
        VSCODE_AGENT_HOST_AHP_JSONL_LOGGING: 'false',
        HOME: home, TMPDIR: home, PATH: dir + ':/usr/bin:/bin', LANG: 'C.UTF-8',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
        NODE_EXTRA_CA_CERTS: ca, SSL_CERT_FILE: ca, DO_NOT_TRACK: '1', COPILOT_OFFLINE: 'true',
        OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_PROTOCOL,
        COPILOT_OTEL_ENABLED: 'true', OTEL_BSP_SCHEDULE_DELAY: '1000', OTEL_METRICS_EXPORTER: 'none',
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: 'NO_CONTENT',
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: 'false',
        COPILOT_OTEL_CAPTURE_IDENTITY: 'false',
        VSCODE_AGENT_HOST_HOST: '127.0.0.1', VSCODE_AGENT_HOST_PORT: String(port),
        VSCODE_AGENT_HOST_TELEMETRY_LEVEL: 'off',
        VSCODE_AGENT_HOST_CODEX_AGENT_ENABLED: 'false', VSCODE_AGENT_HOST_CLAUDE_AGENT_ENABLED: 'false',
        VSCODE_ESM_ENTRYPOINT: 'vs/platform/agentHost/node/agentHostMain',
        VSCODE_NLS_CONFIG: JSON.stringify({
            userLocale: 'en', osLocale: 'en', resolvedLanguage: 'en', defaultMessagesFile: dir + '/out/nls.messages.json'
        })
    };
}

export async function launchAgentGuest(plan: Launch) {
    const { dir, home, cwd, modelId, baseUrl } = plan;
    if (!existsSync(ca)) throw Error();
    const handle = placeholder(process.env);
    const token = readFileSync(0, 'utf8');
    const env = agentEnvironment(plan, token, process.env);
    const model = { profileId: provider, revision: '1', modelId, baseUrl, wireApi: 'responses' } as const;
    const host = spawn(dir + '/node', [
        dir + '/out/bootstrap-fork.js', '--user-data-dir=' + home + '/data',
        '--server-data-dir=' + home + '/server', '--telemetry-level=off', '--log=off'
    ], {
        cwd, env, stdio: ['ignore', 'pipe', 'ignore']
    });
    const stop = () => { host.kill(); };
    process.once('SIGTERM', stop).once('SIGINT', stop);
    host.once('error', () => process.exit(1)).once('exit', () => process.exit(1));
    const timeout = setTimeout(stop, 60000);
    try {
        let banner = '';
        for await (const chunk of host.stdout.iterator({ destroyOnReturn: false })) {
            banner = (banner + chunk).slice(-4096);
            if (/Agent host server listening on 127\.0\.0\.1:8080\s/.test(banner)) break;
        }
        if (host.stdout.readableEnded) throw Error();
        host.stdout.resume();
        const socket = new WebSocket('ws://127.0.0.1:' + port + '/?tkn=' + token, {
            handshakeTimeout: 10000, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false
        });
        socket.on('error', stop).once('close', stop);
        await once(socket, 'open');
        answerHostPings(socket);
        await registerModel(socket, model, AbortSignal.timeout(45000),
            () => authenticate(model, port, { ...env, [key]: handle }));
        clearTimeout(timeout);
        process.stdout.write('ready\n');
    } catch { stop(); }
}
