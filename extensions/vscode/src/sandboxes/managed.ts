import vscode = require('vscode');
import { isDeepStrictEqual } from 'node:util';
import {
    FoundryConnectionError, ManagedClient, managedTarget, type ManagedRecovery, type ManagedTarget
} from '@remote-ahp/aca-provisioning/managed';
import { guid, microsoftScopes, type SandboxIdentity } from '../authentication';
import { cliManagedToken, managedScope } from '../azureCli';
import type { ManagedSandboxAdapter } from '../sandboxAdapters';
import { azureGateway } from '../azureSandboxSettings';
import { authorize, selectIdentity, signIn } from './signIn';

interface Recovery { identity: SandboxIdentity; owner: ManagedRecovery }

function settings(config: vscode.WorkspaceConfiguration) {
    const { endpoint, applicationId, tenantId } = azureGateway(config);
    const target = managedTarget(endpoint, applicationId);
    const tenant = tenantId.toLowerCase();
    if (tenant && !guid.test(tenant)) throw Error();
    return {target, tenant};
}

function client(target: ManagedTarget, identity: SandboxIdentity, silent = false) {
    const scope = managedScope(target.apiId);
    let first = !silent;
    return new ManagedClient(target, async signal => {
        if (identity.provider === 'azureCli') return (await cliManagedToken(identity, target.apiId, signal)).token;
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

async function ensureConnection(credentials: ManagedClient['credentials'], service: 'Git' | 'Foundry',
    account: string, details: string, signal: AbortSignal, reauthorize = false) {
    async function connected() {
        try { return await credentials.status(signal); }
        catch (error) {
            // Only the explicit Foundry command can repair a stale or wrong-account connection.
            if (!(reauthorize && error instanceof FoundryConnectionError)) throw error;
            return false;
        }
    }
    if (await connected()) return true;
    signal.throwIfAborted();
    const action = 'Connect Managed ' + service;
    const approved = await vscode.window.showWarningMessage(action + '?', {
        modal: true, detail: 'Sign in as ' + account + ' in your browser. ' + details
    }, action);
    if (approved !== action) return false;
    const link = await credentials.login(signal);
    signal.throwIfAborted();
    if (!await vscode.env.openExternal(vscode.Uri.parse(link, true))) throw Error();
    const check = 'Check connection';
    if (await vscode.window.showInformationMessage('Finish signing in to Managed ' + service + ' in your browser.', {
        modal: true, detail: 'Keep the final Azure portal tab open in case API Management needs a confirmation code, then return here.'
    }, check) !== check) return false;
    if (await connected()) return true;
    signal.throwIfAborted();
    const code = await vscode.window.showInputBox({
        title: action, password: true, ignoreFocusOut: true,
        prompt: 'Verify the final address starts with https://portal.azure.com/ and copy only the code or consentCode value. Never paste the full URL, a token or a Microsoft sign-in code. Cancel if unsure.',
        validateInput: text => /^[\w.-]{8,256}$/.test(text.trim()) ? undefined : 'Enter the API Management confirmation code only.'
    });
    if (!code?.trim()) return false;
    await credentials.confirm(code.trim(), signal);
    if (!await credentials.status(signal)) throw Error();
    return true;
}

const actions = [
    {label: 'Grant read for 15 minutes', mode: 'read'},
    {label: 'Grant read and push for 2 minutes', mode: 'write'},
    {label: 'Revoke Git access', mode: 'close'}
] as const;

export function managed(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): ManagedSandboxAdapter {
    function validate(recovery: unknown) {
        const {target, tenant} = settings(config);
        const {identity, owner} = recovery as Recovery;
        if (target.endpoint !== owner.target.endpoint || target.apiId !== owner.target.apiId ||
            (tenant && identity.tenant !== tenant) || owner.profile.tenant.toLowerCase() !== identity.tenant) throw Error();
        return {identity, owner, target};
    }

    async function connect(signal: AbortSignal, report: (phase: string) => void, purpose: 'create' | 'git' | 'foundry') {
        let platform;
        try { platform = settings(config); }
        catch {
            void vscode.window.showErrorMessage('Use Configure Sandbox Defaults to set the trusted Managed HTTPS endpoint ending in /enterprise, API application ID and optional tenant ID. Remove conflicting or incomplete legacy settings.');
            return;
        }
        const configForUser = await selectIdentity(context, signal, report);
        if (!configForUser) return;
        const tenant = platform.tenant || configForUser.tenant?.toLowerCase() || (await vscode.window.showInputBox({
            title: 'Managed Mode', prompt: 'Microsoft Entra tenant ID (GUID)',
            validateInput: text => guid.test(text.trim()) ? undefined : 'Enter a tenant GUID.'
        }))?.trim().toLowerCase();
        if (!tenant) return;
        report('checking the Managed tenant and ACA ingress sign-in');
        if (!guid.test(tenant) || (configForUser.tenant && configForUser.tenant.toLowerCase() !== tenant)) throw Error();
        const identity = await authorize(configForUser, tenant, signal);
        const api = client(platform.target, identity);
        report('checking Sandbox.Use and the approved Managed profile');
        const profile = await api.profile(signal);
        if (profile.tenant.toLowerCase() !== tenant) throw Error();
        if (purpose !== 'foundry') {
            report('connecting Managed Git');
            if (!await ensureConnection(api.credentials, 'Git', label(identity),
                'Credential Manager will retain and renew your delegated Azure DevOps access. ' +
                'The sandbox can use it only during approved Git access windows for ' + profile.repository + '.', signal)) return;
        }
        if (purpose !== 'git') {
            const {foundry} = profile;
            if (foundry && 'applicationId' in foundry) {
                report('checking Managed Foundry access. Use Connect Managed Foundry to renew authorization');
                const credentials = api.inferenceCredentials(profile);
                if (!credentials) throw Error();
                if (!await ensureConnection(credentials, 'Foundry', label(identity),
                    'Credential Manager will retain and renew a personal connection to application ' + foundry.applicationId +
                    '. The gateway uses it to obtain Foundry access as you for ' + foundry.account + ' / ' + foundry.deployment +
                    '. Any process in your sandbox can make billable requests, even with Git access closed.',
                    signal, purpose === 'foundry')) return;
            } else if (purpose === 'foundry') {
                void vscode.window.showInformationMessage(foundry ?
                    'This gateway uses a managed identity for Foundry. No personal sign-in is needed.' :
                    'This gateway has no Foundry model configured.');
                return;
            }
        }
        return {identity, api, profile, target: platform.target};
    }

    return {
        validate,
        async link(signal) {
            if (await connect(signal, () => {}, 'git')) void vscode.window.showInformationMessage('Managed Git connected. No sandbox created.');
        },
        async linkInference(signal) {
            if (await connect(signal, () => {}, 'foundry')) void vscode.window.showInformationMessage('Managed Foundry connected. No sandbox created.');
        },
        async checkInference(host, recovery, signal) {
            const {identity, owner, target} = validate(recovery);
            const {foundry} = owner.profile;
            if (!foundry || !('applicationId' in foundry) || !host.assignment || host.assignment.sandbox_id !== owner.id ||
                !isDeepStrictEqual(host.identity, identity) || host.foundryAccount !== foundry.account ||
                host.foundryModel?.deployment !== foundry.deployment) throw Error();
            // Derive the only token audience and origin from the trusted machine settings.
            await client(target, identity, true).checkInference(owner, signal);
        },
        async prepare(signal, report) {
            const connection = await connect(signal, report, 'create');
            if (!connection) return;
            const {identity, api, profile, target} = connection;
            const {foundry} = profile;
            const description = 'Managed · ' + profile.region + ' · ' + profile.repository;
            return {
                summary: label(identity) + ' · ' + profile.region + ' · Entra-protected ' + profile.network + ' ingress\n' +
                    profile.cpu + ' vCPUs · ' + profile.memoryGiB + ' GiB · Lifetime ' + profile.hours + ' h. Disconnect leaves it running.\n' +
                    'Allow a temporary Git read for checkout of ' + profile.repository + '. Access closes before Agent Host starts.' +
                    (foundry ? '\nCopilot CLI uses Foundry ' + foundry.account + ' / ' + foundry.deployment +
                        ('applicationId' in foundry ? ' with your delegated developer identity' :
                            ' via managed identity ' + foundry.identityResourceId.split('/').at(-1)) +
                        '. Any sandbox process can make billable requests attributed to you, even after Git access is revoked.' : ''),
                detail: target.endpoint + '\nTenant ' + profile.tenant + ' · Owner ' + profile.owner +
                    '\nGroup ' + profile.group + '\nImage ' + profile.disk + '\nRepository ' + profile.repository +
                    (profile.ip ? '\nPrivate ingress ' + profile.domain + ' · ' + profile.ip : '') +
                    (foundry ? '\nFoundry Responses · ' + foundry.account + ' · ' + foundry.deployment +
                        ('applicationId' in foundry ? '\nDelegated Foundry application ' + foundry.applicationId :
                            '\nManaged identity ' + foundry.identityResourceId) : ''),
                approve: 'Create Managed Sandbox',
                async create(hooks) {
                    await api.provision(profile, {
                        ...hooks,
                        checkpoint: owner => hooks.checkpoint({identity, owner}, description),
                        saveKey: (assignment, key) => hooks.saveKey({
                            assignment,
                            ...(foundry && {foundryAccount:foundry.account, foundryModel:{deployment:foundry.deployment}})
                        }, key, identity)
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
            await client(owner.target, identity).egress.grant(owner, choice.mode, signal);
            void vscode.window.showInformationMessage(choice.mode === 'close' ? 'Git access revoked for “' + name + '”.' +
                (owner.profile.foundry ? ' Foundry access remains enabled.' : '') :
                'Git access granted for “' + name + '”. Run Git in the sandbox. Use Managed Git Access to revoke early.');
        },
        async remove(recovery, signal) {
            const {identity, owner} = validate(recovery);
            await client(owner.target, identity).remove(owner, signal);
        }
    };
}
