#!/usr/bin/env node
import { linkSync, writeFileSync, unlinkSync, lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { connect, ingressScope } from './index';
import { createProfile, settings } from './profile';
import type { Auth } from './target';

const usage = `remote-ahp connect NAME [--sessions-file PATH] [--foundry-account NAME] [--foundry-deployment ID] [--identity UUID]
remote-ahp connect URL [--auth none|token|bearer]
Delivery: --vscode (default), --stdio or --endpoint-file PATH
Supply the host credential on redirected stdin. Use a private pipe for --stdio.`;

async function credential() {
    if (process.stdin.isTTY) throw Error();
    let value = '';
    for await (const chunk of process.stdin) {
        value += chunk.toString();
        if (value.length > 16386) throw Error();
    }
    return value.replace(/\r?\n$/, '');
}

// Publish a complete discovery document without replacing an existing path.
function publish(file: string, value: string) {
    const temporary = join(dirname(file), '.' + randomUUID());
    writeFileSync(temporary, value, { flag: 'wx', mode: 0o600 });
    try { linkSync(temporary, file); }
    finally { unlinkSync(temporary); }
}

function removeOnExit(file: string) {
    const original = lstatSync(file);
    return () => {
        const current = lstatSync(file, { throwIfNoEntry: false });
        if (current?.dev === original.dev && current.ino === original.ino) unlinkSync(file);
    };
}

async function main([command, target, ...args]: string[]) {
    if (!command || command === '--help' || command === '-h') return console.log(usage);
    if (command !== 'connect' || !target) throw Error();
    const flags = new Map<string, string>();
    while (args.length) {
        const key = args.shift()!;
        if (flags.has(key)) throw Error();
        if (['--stdio','--vscode'].includes(key)) flags.set(key, 'true');
        else {
            const value = args.shift();
            if (!value || value.startsWith('--') || !['--sessions-file','--foundry-account','--foundry-deployment','--auth','--identity','--endpoint-file'].includes(key)) throw Error();
            flags.set(key, value);
        }
    }
    const identity = flags.get('--identity');
    if (identity && (target.includes('://') || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(identity))) throw Error();
    if (['--stdio','--vscode','--endpoint-file'].filter(k => flags.has(k)).length > 1 ||
        (flags.has('--stdio') && process.stdout.isTTY)) throw Error();

    const stop = new AbortController();
    const cancel = () => {
        stop.abort();
        if (!process.stdin.isTTY) process.stdin.destroy();
    };
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    let azure: { getToken(scope: string, options: { abortSignal: AbortSignal }): Promise<{ token: string }> } | undefined;
    const bridge = await connect({
        target, auth: flags.get('--auth') as Auth | undefined,
        sessionsFile: flags.get('--sessions-file'), foundryAccount: flags.get('--foundry-account'),
        foundryModel: flags.has('--foundry-deployment') ? { deployment: flags.get('--foundry-deployment')! } : undefined
    }, {
        credential, signal: stop.signal, log: event => console.error('remote-ahp:', event),
        async accessToken(signal) {
            const sdk = await import('@azure/identity');
            azure ??= identity ? new sdk.ManagedIdentityCredential({ clientId: identity }) : new sdk.DefaultAzureCredential();
            return (await azure.getToken(ingressScope, { abortSignal: signal })).token;
        }
    });
    let cleanup: (() => void) | undefined;
    try {
        const json = JSON.stringify({ url: bridge.url });
        const file = flags.get('--endpoint-file');
        if (flags.has('--stdio')) {
            process.stdout.on('error', bridge.close);
            console.log(json);
        } else if (file) {
            publish(file, json);
            cleanup = removeOnExit(file);
        } else {
            const profile = createProfile(settings(bridge.url));
            const { dir } = profile;
            cleanup = removeOnExit(profile.file);
            const quote = (s: string) => "'" + s.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'";
            console.error(`code --agents --user-data-dir ${quote(dir)} --extensions-dir ${quote(join(dir, 'extensions'))}`);
        }
        await bridge.closed;
    } finally {
        bridge.close();
        cleanup?.();
    }
}

main(process.argv.slice(2)).catch(() => {
    console.error('remote-ahp: check destination, credentials and endpoint delivery.');
    process.exitCode = 1;
});
