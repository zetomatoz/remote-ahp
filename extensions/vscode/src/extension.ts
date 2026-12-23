import vscode = require('vscode');
import { spawn } from 'node:child_process';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createProfile, settings } from '@remote-ahp/core';
import { activateClient } from './client';

export function activate(context: vscode.ExtensionContext) {
    activateClient(context, {
        namespace: 'remoteAhp', name: 'Remote - AHP', category: 'Remote-AHP',
        connectionHint: 'Chat opens in a separate Agents window. Keep this window open for the connection.',
        register(url, signal, log) {
            const { dir, file } = createProfile(settings(url));
            signal.addEventListener('abort', () => {
                try { unlinkSync(file); }
                catch { log('Could not remove the temporary profile settings.'); }
            }, { once: true });
            log('Opening Agents for chat. Keep this window open to run the bridge and use Disconnect here when finished.');
            return openAgents(dir);
        }
    });
}

/** Isolate the generated settings from the user's normal editor and extensions. */
function openAgents(dir: string) {
    // Both macOS app bundles name the internal launcher bin/code.
    const insiders = process.platform !== 'darwin' && vscode.env.appName.includes('Insiders');
    const cli = process.platform === 'win32' ? process.execPath :
        join(vscode.env.appRoot, 'bin', insiders ? 'code-insiders' : 'code');
    const proc = spawn(cli, ['--agents', '--user-data-dir', dir, '--extensions-dir', join(dir, 'extensions')],
        { stdio: 'ignore', detached: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, VSCODE_IPC_HOOK_CLI: undefined } });
    return new Promise<void>((resolve, reject) => {
        proc.once('error', reject);
        proc.once('spawn', () => { proc.unref(); resolve(); });
    });
}
