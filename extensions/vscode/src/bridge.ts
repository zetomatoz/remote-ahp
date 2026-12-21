import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { accessSync, constants } from 'node:fs';

export function executable(extensionPath: string, override: string): string {
    const name = process.platform === 'win32' ? 'remote-ahp.exe' : 'remote-ahp';
    const path = override || join(extensionPath, 'out', 'native', name);
    if (!isAbsolute(path)) throw Error();
    accessSync(path, constants.X_OK);
    return path;
}

export interface Host {
    target: string;
    auth?: 'none' | 'token' | 'bearer';
    sessionsFile?: string;
    foundryAccount?: string;
    credentialFile?: string;
    trialAci?: string;
}

export function plan(host: Host) {
    const { target, auth, sessionsFile, foundryAccount, trialAci, credentialFile } = host;
    const direct = /^wss?:\/\//i.test(target);
    const args = ['connect', target, '--stdio'];
    if (direct) {
        const url = new URL(target);
        if (/[?#@\s]/.test(target) || url.username || url.password ||
            (url.protocol === 'ws:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) ||
            sessionsFile || foundryAccount || trialAci) throw Error();
        args.push('--auth', auth ?? 'none');
    } else {
        if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(target) || auth) throw Error();
        if (sessionsFile) {
            if (!isAbsolute(sessionsFile)) throw Error();
            args.push('--sessions-file', sessionsFile);
        }
        if (foundryAccount) args.push('--foundry-account', foundryAccount);
        if (trialAci) args.push('--trial-aci', trialAci, '--verify-ingress');
    }
    const needsSecret = !direct || (!!auth && auth !== 'none');
    if (credentialFile && (!needsSecret || !isAbsolute(credentialFile))) throw Error();
    return { args, needsSecret };
}

export function profile(line: string) {
    const { url } = JSON.parse(line);
    const match = typeof url === 'string' && /^(ws:\/\/127\.0\.0\.1:[1-9]\d{0,4})\/\?tkn=([0-9a-f]{64})$/i.exec(url);
    if (!match || !new URL(url).port) throw Error();
    return {
        'chat.remoteAgentHostsEnabled': true,
        'chat.remoteAgentHostsAutoConnect': true,
        'chat.remoteAgentHosts': [{ name: 'Remote - AHP', address: match[1], connectionToken: match[2] }],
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
    const child = spawn(exe, args, {
        windowsHide: true, env: args.includes('--trial-aci')
            ? { ...process.env, AZURE_TOKEN_CREDENTIALS: 'AzureCliCredential' } : process.env
    });
    child.stdin.on('error', () => child.kill());
    child.stdin.end(secret);
    // Only forward recognized events. A child can print URLs or credentials.
    child.stderr.on('data', buf => {
        const text = buf.toString();
        if (text.includes('PASS missing and invalid')) log('Ingress controls passed.');
        if (text.includes('PASS AHP')) log('Foundry model registered.');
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
        const timer = setTimeout(() => { child.kill(); reject(Error()); }, 120000);
        const fail = () => { clearTimeout(timer); reject(Error()); };
        child.once('error', fail);
        child.once('close', fail);
        function read(data: Buffer) {
            line += data.toString();
            if (line.length <= 1024 && !line.includes('\n')) return;
            child.stdout.off('data', read);
            clearTimeout(timer);
            try { resolve(profile(line)); }
            catch { child.kill(); reject(Error()); }
        }
        child.stdout.on('data', read);
    });
}
