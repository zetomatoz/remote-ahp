import vscode = require('vscode');
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { resolveHost, validateSecret } from '@remote-ahp/core';
import { secretKey } from './authentication';
import type { Host } from './bridge';

const assignments = 'remote-ahp.imports.v1';
export interface Assignment extends Host {
    savedKey: string;
}

export function imported(context: vscode.ExtensionContext): Assignment[] {
    return context.globalState.get<Assignment[]>(assignments, []);
}

export async function forget(context: vscode.ExtensionContext, host: Host) {
    // Keep forgetting possible after a disposable sandbox and map are gone.
    const saved = imported(context);
    const match = saved.find(item => item.sessionsFile === host.sessionsFile && item.target === host.target);
    const key = match?.savedKey ?? secretKey(resolveHost(host));
    await context.secrets.delete(key);
    if (match) await context.globalState.update(assignments, saved.filter(item => item.savedKey !== key));
}

// Import only on an explicit user action. A map cannot supply a path to a local credential.
export async function importWorkspace(context: vscode.ExtensionContext, category: string, reserved: string[]) {
    const sessionsFile = (await vscode.window.showInputBox({
        title: 'Import ACA workspace',
        prompt: 'Full path of a trusted, single-workspace sessions.json next to its host.key'
    }))?.trim();
    if (!sessionsFile) return;
    if (!isAbsolute(sessionsFile) || basename(sessionsFile) !== 'sessions.json') throw Error();
    const names = Object.keys(JSON.parse(await readFile(sessionsFile, 'utf8')));
    if (names.length !== 1) throw Error();
    const target = names[0];
    if (reserved.includes(target)) throw Error();
    const destination = resolveHost({ target, sessionsFile });
    if (destination.kind !== 'aca') throw Error();
    const account = await vscode.window.showInputBox({
        title: 'Optional Foundry registration',
        prompt: 'Foundry account name for an empty or matching host. Leave blank to keep the existing model configuration.',
        validateInput: value => !value || /^[a-z][a-z0-9]{2,40}$/.test(value) ? undefined : 'Invalid account name.'
    });
    if (account === undefined) return;
    const savedKey = secretKey(destination);
    const items = imported(context);
    if (items.some(item => item.target === target && item.savedKey !== savedKey)) {
        void vscode.window.showErrorMessage('Forget the previous assignment with this name before importing a replacement.');
        return;
    }
    const action = 'Import and save';
    const choice = await vscode.window.showInformationMessage(
        'Import ' + target + ' for ' + destination.network + ' ACA ingress?',
        { modal: true, detail: 'Check the sandbox ID against your assignment: ' + destination.id +
            '. Store the adjacent host.key in VS Code Secret Storage for this destination.' }, action);
    if (choice !== action) return;
    const file = await open(join(dirname(sessionsFile), 'host.key'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 1026 || (process.platform !== 'win32' &&
            ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))) throw Error();
        const value = (await file.readFile('utf8')).replace(/\r?\n$/, '');
        validateSecret(destination, value);
        await context.secrets.store(savedKey, value);
    } finally {
        await file.close();
    }
    await context.globalState.update(assignments, [
        ...items.filter(item => item.savedKey !== savedKey),
        { target, sessionsFile, foundryAccount: account || undefined, savedKey }
    ]);
    void vscode.window.showInformationMessage('Workspace imported. Run ' + category + ': Connect to Host... to connect.');
}
