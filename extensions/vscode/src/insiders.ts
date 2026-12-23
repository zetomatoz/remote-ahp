import vscode = require('vscode');
import { localEndpoint } from '@remote-ahp/core';
import { activateClient } from './client';

// Keep the experimental API surface private to this entry point.
type AgentChat = typeof vscode.chat & {
    registerRemoteAgentHost?(host: { name: string; address: string; connectionToken: string }): vscode.Disposable;
};
const name = 'Remote - AHP Insiders';
const unavailable = 'Cannot register the host in memory. Restart VS Code Insiders with ' +
    '--enable-proposed-api=zetomatoz.remote-ahp-insiders and use a compatible build.';

export function activate(context: vscode.ExtensionContext) {
    const chat = vscode.chat as AgentChat;
    activateClient(context, {
        namespace: 'remoteAhpInsiders', name, category: 'Remote-AHP Insiders',
        connectionHint: 'Connect adds Remote - AHP Insiders to the environment picker in this Agents window.',
        check() {
            const workspace = vscode.workspace as typeof vscode.workspace & { readonly isAgentManaged?: boolean };
            if (!vscode.env.appName.includes('Insiders') || !workspace.isAgentManaged) {
                return 'Run Remote-AHP Insiders: Connect to Host... in the VS Code Insiders Agents window.';
            }
            const config = workspace.getConfiguration('chat');
            if (!config.get('remoteAgentHostsEnabled', true)) return 'Remote Agent Hosts are disabled in this window.';
            if (config.get('tools.global.autoApprove') === true || config.get('tools.terminal.enableAutoApprove') === true) {
                return 'Set chat.tools.global.autoApprove and chat.tools.terminal.enableAutoApprove to false in Insiders for manual tool approval.';
            }
            try {
                if (typeof chat?.registerRemoteAgentHost === 'function') return;
            } catch { /* VS Code can deny access to the proposal. */ }
            return unavailable;
        },
        register(url, signal, log) {
            const endpoint = localEndpoint(url);
            try {
                const registration = chat.registerRemoteAgentHost?.({ name, ...endpoint });
                if (typeof registration?.dispose !== 'function') throw Error();
                signal.addEventListener('abort', () => {
                    try { registration.dispose(); }
                    catch { log('Could not remove the Agent Host registration. Reload the Agents window.'); }
                }, { once: true });
                log('Local bridge registered in memory in this Agents window.');
            } catch {
                void vscode.window.showErrorMessage(unavailable);
                throw Error();
            }
        }
    });
}
