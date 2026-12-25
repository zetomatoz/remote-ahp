import vscode = require('vscode');
import {
    EnterpriseClient, enterpriseTarget, type EnterpriseProfile, type EnterpriseRecovery, type EnterpriseTarget
} from '@remote-ahp/aca-provisioning/enterprise';
import { guid, microsoftScopes, type SandboxIdentity } from '../authentication';
import { cliEnterpriseToken, enterpriseScope } from '../azureCli';
import type { SandboxProvider } from '../sandboxes';
import { authorize, selectIdentity, signIn } from './signIn';

interface Recovery { identity: SandboxIdentity; owner: EnterpriseRecovery }
interface EnterpriseProvider extends SandboxProvider {
    link(signal: AbortSignal): Promise<void>;
    validate(recovery: unknown): Recovery;
    access(name: string, recovery: unknown, canGrant: boolean, signal: AbortSignal): Promise<void>;
}

function settings(config: vscode.WorkspaceConfiguration) {
    // Neither workspace settings nor a repository manifest can select a token recipient.
    const read = (key: string) => config.inspect<string>('sandboxes.enterprise.' + key)?.globalValue?.trim() ?? '';
    const target = enterpriseTarget(read('endpoint'), read('applicationId'));
    const tenant = read('tenantId').toLowerCase();
    if (tenant && !guid.test(tenant)) throw Error();
    return {target, tenant};
}

function client(target: EnterpriseTarget, identity: SandboxIdentity) {
    const scope = enterpriseScope(target.apiId);
    let first = true;
    return new EnterpriseClient(target, async signal => {
        if (identity.provider === 'azureCli') return (await cliEnterpriseToken(identity, target.apiId, signal)).token;
        if (!identity.account?.id) throw Error();
        if (first) {
            const session = await signIn(scope, identity, signal, identity.account);
            first = false;
            return session.accessToken;
        }
        // No interactive sign-in during polling or compensating cleanup.
        const { account } = identity;
        const session = await vscode.authentication.getSession('microsoft', microsoftScopes(scope, identity), {account, silent: true});
        if (!session?.accessToken || session.account.id !== account.id) throw Error();
        return session.accessToken;
    });
}

function label(identity: SandboxIdentity) {
    return identity.provider === 'azureCli' ? identity.user + ' (Azure CLI)' : identity.account.label;
}

async function ensureGit(api: EnterpriseClient, profile: EnterpriseProfile, account: string, signal: AbortSignal) {
    if (await api.gitStatus(signal)) return true;
    const action = 'Connect Enterprise Git';
    const approved = await vscode.window.showWarningMessage('Connect your developer account to API Management?', {
        modal: true,
        detail: 'Sign in as ' + account + ' in your browser. Credential Manager will retain and renew your delegated Azure DevOps access. ' +
            'The sandbox can use it only during approved Git access windows for ' + profile.repository + '.'
    }, action);
    if (approved !== action) return false;
    const link = await api.login(signal);
    signal.throwIfAborted();
    if (!await vscode.env.openExternal(vscode.Uri.parse(link, true))) throw Error();
    const check = 'Check connection';
    if (await vscode.window.showInformationMessage('Finish signing in to Enterprise Git in your browser.', {
        modal: true, detail: 'Keep the final Azure portal tab open in case API Management needs a confirmation code, then return here.'
    }, check) !== check) return false;
    if (await api.gitStatus(signal)) return true;
    const code = await vscode.window.showInputBox({
        title: 'Connect Enterprise Git', password: true, ignoreFocusOut: true,
        prompt: 'Verify the final address starts with https://portal.azure.com/ and copy only the code or consentCode value. Never paste the full URL, a token or a Microsoft sign-in code. Cancel if unsure.',
        validateInput: text => /^[\w.-]{8,256}$/.test(text.trim()) ? undefined : 'Enter the API Management confirmation code only.'
    });
    if (!code?.trim()) return false;
    await api.confirm(code.trim(), signal);
    if (!await api.gitStatus(signal)) throw Error();
    return true;
}

const actions = [
    {label: 'Grant read for 15 minutes', mode: 'read'},
    {label: 'Grant read and push for 2 minutes', mode: 'write'},
    {label: 'Revoke Git access', mode: 'close'}
] as const;

export function enterprise(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): EnterpriseProvider {
    function validate(recovery: unknown) {
        const {target, tenant} = settings(config);
        const {identity, owner} = recovery as Recovery;
        if (target.endpoint !== owner.target.endpoint || target.apiId !== owner.target.apiId ||
            (tenant && identity.tenant !== tenant) || owner.profile.tenant.toLowerCase() !== identity.tenant) throw Error();
        return {identity, owner};
    }

    async function connect(signal: AbortSignal, report: (phase: string) => void) {
        let platform;
        try { platform = settings(config); }
        catch {
            void vscode.window.showErrorMessage('Use Configure Sandbox Defaults to set the trusted Enterprise HTTPS endpoint ending in /enterprise, API application ID and optional tenant ID.');
            return;
        }
        const configForUser = await selectIdentity(context, signal, report);
        if (!configForUser) return;
        const tenant = platform.tenant || configForUser.tenant?.toLowerCase() || (await vscode.window.showInputBox({
            title: 'Enterprise Mode', prompt: 'Microsoft Entra tenant ID (GUID)',
            validateInput: text => guid.test(text.trim()) ? undefined : 'Enter a tenant GUID.'
        }))?.trim().toLowerCase();
        if (!tenant) return;
        report('checking the Enterprise tenant and ACA ingress sign-in');
        if (!guid.test(tenant) || (configForUser.tenant && configForUser.tenant.toLowerCase() !== tenant)) throw Error();
        const identity = await authorize(configForUser, tenant, signal);
        const api = client(platform.target, identity);
        report('checking Sandbox.Use and the approved Enterprise profile');
        const profile = await api.profile(signal);
        if (profile.tenant.toLowerCase() !== tenant) throw Error();
        report('connecting Enterprise Git');
        if (!await ensureGit(api, profile, label(identity), signal)) return;
        return {identity, api, profile, target: platform.target};
    }

    return {
        validate,
        async link(signal) {
            if (await connect(signal, () => {})) void vscode.window.showInformationMessage('Enterprise Git connected. No sandbox created.');
        },
        async prepare(signal, report) {
            const connection = await connect(signal, report);
            if (!connection) return;
            const {identity, api, profile, target} = connection;
            const description = 'Enterprise · ' + profile.region + ' · ' + profile.repository;
            return {
                summary: label(identity) + ' · ' + profile.region + ' · Entra-protected ' + profile.network + ' ingress\n' +
                    profile.cpu + ' vCPUs · ' + profile.memoryGiB + ' GiB · Lifetime ' + profile.hours + ' h. Disconnect leaves it running.\n' +
                    'Allow a temporary Git read for checkout of ' + profile.repository + '. Access closes before Agent Host starts.',
                detail: target.endpoint + '\nTenant ' + profile.tenant + ' · Owner ' + profile.owner +
                    '\nGroup ' + profile.group + '\nImage ' + profile.disk + '\nRepository ' + profile.repository +
                    (profile.ip ? '\nPrivate ingress ' + profile.domain + ' · ' + profile.ip : ''),
                approve: 'Create Enterprise Sandbox',
                async create(hooks) {
                    await api.provision(profile, {
                        ...hooks,
                        checkpoint: owner => hooks.checkpoint({identity, owner}, description),
                        saveKey: (assignment, key) => hooks.saveKey({assignment}, key, identity)
                    });
                }
            };
        },
        async access(name, recovery, canGrant, signal) {
            const {identity, owner} = validate(recovery);
            const choice = await vscode.window.showQuickPick(actions.filter(item => canGrant || item.mode === 'close'), {
                title: 'Git access for “' + name + '”', placeHolder: owner.profile.repository
            });
            if (!choice) return;
            if (choice.mode !== 'close') {
                const approved = await vscode.window.showWarningMessage(choice.label + ' in “' + name + '”?', {
                    modal: true,
                    detail: owner.profile.repository + '\nAny process in this sandbox can ' +
                        (choice.mode === 'write' ? 'read and push changes' : 'read repository data') + ' as ' + label(identity) +
                        ' during this window. Disconnecting does not revoke access.'
                }, choice.label);
                if (approved !== choice.label) return;
            }
            await client(owner.target, identity).grant(owner, choice.mode, signal);
            void vscode.window.showInformationMessage(choice.mode === 'close' ? 'Git access revoked for “' + name + '”.' :
                'Git access granted for “' + name + '”. Run Git in the sandbox. Use Enterprise Git Access to revoke early.');
        },
        async remove(recovery, signal) {
            const {identity, owner} = validate(recovery);
            await client(owner.target, identity).remove(owner, signal);
        }
    };
}
