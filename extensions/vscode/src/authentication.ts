import type * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Destination, ingressScope, validateSecret } from '@remote-ahp/core';

type Editor = Pick<typeof vscode, 'window' | 'authentication'>;

// A renamed alias must never send a saved credential to a different destination.
export function secretKey(target: Destination) {
    const identity = target.kind === 'aca'
        ? [target.kind, target.id, target.host, target.ip]
        : [target.kind, target.url, target.auth];
    return 'remote-ahp.v1.' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

export async function readCredential(editor: Editor, storage: vscode.SecretStorage, target: Destination,
    file?: string): Promise<string> {
    const key = secretKey(target);
    const saved = file ? (await readFile(file, 'utf8')).replace(/\r?\n$/, '') : await storage.get(key);
    if (saved !== undefined) {
        validateSecret(target, saved);
        return saved;
    }
    const value = await editor.window.showInputBox({
        password: true, ignoreFocusOut: true,
        prompt: target.kind === 'aca' ? 'Enter the Agent Host key supplied by your platform team' :
            'Enter the direct server credential'
    });
    if (!value) throw Error('Cancelled');
    validateSecret(target, value);
    const choice = await editor.window.showQuickPick(['Use once', 'Save in VS Code Secret Storage'], {
        title: 'Remote - AHP', placeHolder: 'Remember this credential for this destination?'
    });
    if (!choice) throw Error('Cancelled');
    if (choice === 'Save in VS Code Secret Storage') await storage.store(key, value);
    return value;
}

// Preserve the original storage key and untagged Microsoft records from 0.6.
export const accountKey = 'remote-ahp.microsoftConfig';
export interface MicrosoftConfig { provider?: 'microsoft'; tenant?: string; clientId?: string }
export interface AzureCliIdentity {
    provider: 'azureCli';
    tenant: string;
    subscriptionId: string;
    user: string;
}
export type SignIn = MicrosoftConfig | AzureCliIdentity;
export type SandboxIdentity = AzureCliIdentity | (MicrosoftConfig & {
    tenant: string;
    account: vscode.AuthenticationSessionAccountInformation;
});
export const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function microsoftScopes(scope: string, { tenant, clientId, provider }: MicrosoftConfig) {
    if (provider !== undefined && provider !== 'microsoft') throw Error('Unknown sign-in method.');
    const scopes = [scope];
    if (tenant) {
        if (!guid.test(tenant)) throw Error('Invalid tenant.');
        scopes.push('VSCODE_TENANT:' + tenant);
    }
    if (clientId) {
        if (!tenant || !guid.test(clientId)) throw Error('Invalid client application.');
        scopes.push('VSCODE_CLIENT_ID:' + clientId);
    }
    return scopes;
}

export async function microsoft(editor: Editor, signal: AbortSignal, disconnect: () => void,
    config: MicrosoftConfig = {}, expected?: vscode.AuthenticationSessionAccountInformation, scope = ingressScope) {
    const scopes = microsoftScopes(scope, config);
    const auth = editor.authentication;
    const session = await auth.getSession('microsoft', scopes, expected ? { createIfNone: true, account: expected } : { createIfNone: true });
    signal.throwIfAborted();
    const account = session.account;
    if (expected && expected.id !== account.id) throw Error('Microsoft account changed.');
    async function current() {
        signal.throwIfAborted();
        const next = await auth.getSession('microsoft', scopes, { account, silent: true });
        signal.throwIfAborted();
        if (!next?.accessToken || next.account.id !== account.id) throw Error('Sign in again.');
        return next.accessToken;
    }
    const subscription = auth.onDidChangeSessions(event => {
        if (event.provider.id === 'microsoft') void current().catch(disconnect);
    });
    signal.addEventListener('abort', () => subscription.dispose(), { once: true });
    return async (request: AbortSignal) => {
        request.throwIfAborted();
        try { return await current(); }
        catch { disconnect(); throw Error('Sign in again.'); }
    };
}
