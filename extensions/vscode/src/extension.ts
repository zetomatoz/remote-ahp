import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Host, authModes, executable, extensionName, isWebSocket, launch, plan } from './bridge';

const commands = {
    connect: 'remoteAhp.connect',
    disconnect: 'remoteAhp.disconnect',
    log: 'remoteAhp.log'
} as const;

async function choose(hosts: Host[]): Promise<Host | undefined> {
    const pick = await vscode.window.showQuickPick([
        ...hosts.map(host => ({ label: host.target, host })),
        { label: 'Enter a session name or WebSocket URL...', description: '', host: undefined }
    ], { title: extensionName, placeHolder: 'Choose a trusted Agent Host' });
    if (!pick || pick.host) return pick?.host;

    const target = (await vscode.window.showInputBox({
        prompt: 'Azure session name or trusted WebSocket URL without credentials',
        placeHolder: 'fix or wss://agents.example.org/ahp'
    }))?.trim();
    if (!target) return;
    if (!isWebSocket(target)) return { target };

    const auth = await vscode.window.showQuickPick(authModes, { title: 'Server authentication' });
    if (auth === 'none' || auth === 'token' || auth === 'bearer') return { target, auth };
}

/** Isolate the generated settings from the user's normal editor and extensions. */
function openAgents(dir: string) {
    const cli = process.platform === 'win32' ? process.execPath :
        join(vscode.env.appRoot, 'bin', vscode.env.appName.includes('Insiders') ? 'code-insiders' : 'code');
    const proc = spawn(cli, ['--agents', '--user-data-dir', dir, '--extensions-dir', join(dir, 'extensions')],
        { stdio: 'ignore', detached: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, VSCODE_IPC_HOOK_CLI: undefined } });
    return new Promise<void>((resolve, reject) => {
        proc.once('error', reject);
        proc.once('spawn', () => { proc.unref(); resolve(); });
    });
}

export function activate(context: vscode.ExtensionContext) {
    const output = vscode.window.createOutputChannel(extensionName, { log: true });
    const log = (s: string) => output.info(s);
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    status.command = commands.disconnect;
    status.tooltip = 'Disconnect Remote - AHP';
    let stop: (() => void) | undefined;
    let busy = false;

    async function connect() {
        if (busy || stop) {
            void vscode.window.showInformationMessage('Disconnect the current Remote - AHP bridge first.');
            return;
        }
        busy = true;
        try {
            const config = vscode.workspace.getConfiguration('remoteAhp');
            const override = config.get<string>('executable', '');
            let exe: string;
            try {
                exe = executable(context.extensionPath, override);
            } catch {
                void vscode.window.showErrorMessage(override
                    ? 'Cannot run remoteAhp.executable. Clear the setting to use the bundled bridge.'
                    : 'The bundled bridge is missing or cannot run. Reinstall Remote - AHP for this platform.');
                return;
            }

            const host = await choose(config.get<Host[]>('hosts', []));
            if (!host) return;
            const { args, needsSecret } = plan(host);
            const secret = !needsSecret ? '' : host.credentialFile ?
                readFileSync(host.credentialFile, 'utf8').trimEnd() :
                await vscode.window.showInputBox({ password: true, prompt: 'Enter the credential for this connection' });
            if (needsSecret && !secret) return;

            log(override ? 'Starting the configured bridge.' : 'Starting the bundled bridge.');
            const { child, ready } = launch(exe, args, secret ?? '', log);
            let file: string | undefined;

            const disconnect = () => {
                if (stop !== disconnect) return;
                stop = undefined;
                child.kill();
                status.hide();
                if (file) {
                    try { unlinkSync(file); }
                    catch { log('Could not remove the temporary profile settings.'); }
                }
                log('Bridge stopped.');
            };

            stop = disconnect;
            child.once('close', disconnect);
            status.text = '$(sync~spin) Remote - AHP';
            status.show();

            const settings = await ready;
            if (stop !== disconnect) return;

            const dir = mkdtempSync(join(tmpdir(), 'remote-ahp-'));
            mkdirSync(join(dir, 'User'), { mode: 0o700 });
            file = join(dir, 'User', 'settings.json');
            writeFileSync(file, JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
            log('Local bridge ready. Isolated profile: ' + dir);
            await openAgents(dir);
            if (stop === disconnect) status.text = '$(remote) Remote - AHP';
        } catch {
            stop?.();
            log('Connection failed. Check the host settings, credential and remote-ahp executable.');
            output.show(true);
        } finally { busy = false; }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand(commands.connect, connect),
        vscode.commands.registerCommand(commands.disconnect, () => stop?.()),
        vscode.commands.registerCommand(commands.log, () => output.show()),
        { dispose: () => stop?.() }, status, output
    );
}
