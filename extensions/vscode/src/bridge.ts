import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { accessSync, constants } from 'node:fs';

export const extensionName = 'Remote - AHP';
export const authModes = ['none', 'token', 'bearer'] as const;
export const isWebSocket = (target: string) => /^wss?:\/\//i.test(target);

const discoveryTimeoutMs = 120_000;
const maxEndpointLength = 1024;

/** Use the bundled platform binary unless the user supplied an absolute path. */
export function executable(extensionPath: string, override: string): string {
    const name = process.platform === 'win32' ? 'remote-ahp.exe' : 'remote-ahp';
    const path = override || join(extensionPath, 'out', 'native', name);
    if (!isAbsolute(path)) throw Error();
    accessSync(path, constants.X_OK);
    return path;
}

/** A saved destination. Only the Azure route consumes a session map or Foundry account. */
export interface Host {
    /** Workspace alias or a credential-free WebSocket URL. */
    target: string;
    /** Direct URL authentication. The child receives the credential over stdin. */
    auth?: typeof authModes[number];
    sessionsFile?: string;
    foundryAccount?: string;
    /** Optional absolute path to a single-line secret, never the secret itself. */
    credentialFile?: string;
}

/** Validate the route before asking the user for a credential. */
export function plan(host: Host) {
    const { target, auth, sessionsFile, foundryAccount, credentialFile } = host;
    const direct = isWebSocket(target);
    const args = ['connect', target, '--stdio'];

    if (direct) {
        const url = new URL(target);
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (/[?#@\\\s]/.test(target) || url.username || url.password || url.port === '0' ||
            (url.protocol === 'ws:' && !loopback) || sessionsFile || foundryAccount ||
            (auth !== undefined && !authModes.includes(auth))) {
            throw Error('Invalid direct Agent Host configuration.');
        }

        args.push('--auth', auth ?? 'none');
    } else {
        if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(target) || auth) throw Error();
        if (sessionsFile) {
            if (!isAbsolute(sessionsFile)) throw Error();
            args.push('--sessions-file', sessionsFile);
        }
        if (foundryAccount) args.push('--foundry-account', foundryAccount);
    }

    const needsSecret = !direct || (!!auth && auth !== 'none');
    if (credentialFile && (!needsSecret || !isAbsolute(credentialFile))) throw Error();
    return { args, needsSecret };
}

/** Accept only a local endpoint. Remote credentials never enter the VS Code profile. */
export function profile(line: string) {
    const { url } = JSON.parse(line);
    const match = typeof url === 'string' && /^(ws:\/\/127\.0\.0\.1:[1-9]\d{0,4})\/\?tkn=([0-9a-f]{64})$/i.exec(url);
    if (!match || !new URL(url).port) throw Error();
    return {
        'chat.remoteAgentHostsEnabled': true,
        'chat.remoteAgentHostsAutoConnect': true,
        'chat.remoteAgentHosts': [{ name: extensionName, address: match[1], connectionToken: match[2] }],
        'chat.agentHost.enabled': true,
        'chat.agentHost.byokModels.enabled': true,
        'chat.agentHost.byokModels.directEndpoints.enabled': true,
        'chat.tools.terminal.enableAutoApprove': false,
        'extensions.autoUpdate': false,
        'telemetry.telemetryLevel': 'off'
    };
}

export function launch(exe: string, args: string[], secret: string, log: (s: string) => void) {
    if (!isAbsolute(exe)) throw Error();
    const child = spawn(exe, args, { windowsHide: true });
    child.stdin.on('error', () => child.kill());
    child.stdin.end(secret);

    // Only forward recognized events. A child can print URLs or credentials.
    child.stderr.on('data', buf => {
        const text = buf.toString();
        // Older 0.2.0 executable overrides use the original registration message.
        if (text.includes('Foundry model registered') || text.includes('PASS AHP')) log('Foundry model registered.');
        if (text.includes('Connected client')) log('Upstream WebSocket opened.');
        if (text.includes('relay ended')) log('Upstream WebSocket closed.');
        const stage = /remote-ahp: ([a-zA-Z -]+) failed \(/.exec(text);
        if (stage) log('Bridge failed during ' + stage[1] + '.');
    });
    return { child, ready: discover(child) };
}

function discover(child: ChildProcessWithoutNullStreams) {
    return new Promise<ReturnType<typeof profile>>((resolve, reject) => {
        let line = '';
        const timer = setTimeout(() => { child.kill(); reject(Error()); }, discoveryTimeoutMs);
        const fail = () => { clearTimeout(timer); reject(Error()); };
        child.once('error', fail);
        child.once('close', fail);

        function read(data: Buffer) {
            line += data.toString();
            if (line.length <= maxEndpointLength && !line.includes('\n')) return;
            child.stdout.off('data', read);
            clearTimeout(timer);
            try { resolve(profile(line)); }
            catch { child.kill(); reject(Error()); }
        }

        child.stdout.on('data', read);
    });
}
