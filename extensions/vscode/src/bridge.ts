import { type Host as CoreHost, localEndpoint, validateHost } from '@remote-ahp/core';
export { isWebSocket, authModes } from '@remote-ahp/core';
import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { accessSync, constants } from 'node:fs';

const discoveryTimeoutMs = 120_000;
const maxEndpointLength = 1024;

export function executable(path: string): string {
    if (!isAbsolute(path)) throw Error();
    accessSync(path, constants.X_OK);
    return path;
}

/** A saved destination. Only the Azure route consumes a session map or Foundry account. */
export interface Host extends CoreHost {
    /** Optional absolute path to a single-line secret, never the secret itself. */
    credentialFile?: string;
}

/** Validate the route before asking the user for a credential. */
export function plan(host: Host) {
    const { target, sessionsFile, foundryAccount, credentialFile } = host;
    const route = validateHost(host);
    const args = ['connect', target, '--stdio'];
    if (route.kind === 'direct') {
        args.push('--auth', route.auth);
    } else {
        if (sessionsFile) {
            if (!isAbsolute(sessionsFile)) throw Error();
            args.push('--sessions-file', sessionsFile);
        }
        if (foundryAccount) args.push('--foundry-account', foundryAccount);
    }
    const needsSecret = route.kind === 'aca' || route.auth !== 'none';
    if (credentialFile && (!needsSecret || !isAbsolute(credentialFile))) throw Error();
    return { args, needsSecret };
}

export function launch(exe: string, args: string[], secret: string, log: (s: string) => void) {
    if (!isAbsolute(exe)) throw Error();
    const child = spawn(exe, args, { windowsHide: true });
    child.stdin.on('error', () => child.kill());
    child.stdin.end(secret);

    // Only forward recognized events. A child can print URLs or credentials.
    child.stderr.on('data', buf => {
        const text = buf.toString();
        if (text.includes('remote-ahp: connected')) log('Upstream WebSocket opened.');
        if (text.includes('remote-ahp: failed')) log('Upstream connection failed.');
    });
    return { child, ready: discover(child) };
}

function discover(child: ChildProcessWithoutNullStreams) {
    return new Promise<string>((resolve, reject) => {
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
            try {
                if (line.length > maxEndpointLength) throw Error();
                const { url } = JSON.parse(line);
                localEndpoint(url);
                resolve(url);
            }
            catch { child.kill(); reject(Error()); }
        }

        child.stdout.on('data', read);
    });
}
