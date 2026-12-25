import vscode = require('vscode');
import { accountKey, microsoftScopes, type SandboxIdentity as Identity, type MicrosoftConfig, type SignIn } from '../authentication';
import { ingressScope } from '@remote-ahp/core';
import { cliAccount, cliToken } from '../azureCli';

export async function signIn(scope: string, config: MicrosoftConfig, signal: AbortSignal, expected?: vscode.AuthenticationSessionAccountInformation) {
    signal.throwIfAborted();
    const result = await vscode.authentication.getSession('microsoft', microsoftScopes(scope, config),
        { createIfNone: true, account: expected });
    signal.throwIfAborted();
    if (!result.accessToken || !result.account.id || (expected && expected.id !== result.account.id)) throw Error();
    return result;
}

export async function selectIdentity(context: vscode.ExtensionContext, signal: AbortSignal, report: (phase: string) => void) {
    const saved = context.globalState.get<SignIn>(accountKey);
    if (saved) return saved;
    const choice = await vscode.window.showQuickPick([
        { provider: 'microsoft', label: 'VS Code Microsoft sign-in', description: 'Use the editor’s Microsoft Authentication provider' },
        { provider: 'azureCli', label: 'Azure CLI', description: 'Use the active az login account and subscription for this sandbox' }
    ], { title: 'Sign-in for this sandbox' });
    if (!choice) return;
    if (choice.provider === 'microsoft') return {};
    report('checking the current Azure CLI user and subscription');
    return cliAccount(signal);
}

export async function authorize(config: SignIn, tenant: string, signal: AbortSignal, subscriptionId?: string): Promise<Identity> {
    if (config.provider === 'azureCli') {
        if (subscriptionId && config.subscriptionId !== subscriptionId.toLowerCase()) throw Error('Different subscription.');
        await cliToken(config, ingressScope, signal);
        return config;
    }
    const { account } = await signIn(ingressScope, { ...config, tenant }, signal);
    return { tenant, clientId: config.clientId, account: { id: account.id, label: account.label } };
}
