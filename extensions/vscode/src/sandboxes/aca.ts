import vscode = require('vscode');
import { isIPv4 } from 'node:net';
import { createProvisioner, DATA_PLANE_SCOPE, validatePlan, type Group, type Foundry,
    type Ownership, type Route } from '@remote-ahp/aca-provisioning';
import { ingressScope } from '@remote-ahp/core';
import { accountKey, guid, microsoftScopes, type MicrosoftConfig, type SandboxIdentity as Identity, type SignIn } from '../authentication';
import { cliAccount, cliToken } from '../azureCli';
import type { SandboxProvider } from '../sandboxes';

type Account = vscode.AuthenticationSessionAccountInformation;
interface Recovery { identity: Identity; owner: Ownership }
interface GroupInfo {
    id: string;
    location: string;
    properties: { provisioningState: string; publicNetworkAccess?: string; environmentId?: string; defaultDomain?: string };
    identity?: { userAssignedIdentities?: Record<string, unknown> };
}

const resource = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/([a-z0-9_.-]{1,90})\/providers\/Microsoft\.App\/sandboxGroups\/([a-z0-9-]{1,63})$/i;
const privateIp = (ip: string) => isIPv4(ip) && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
const title = 'Azure Container Apps Sandboxes';

async function input(prompt: string, valid: (value: string) => boolean, value?: string) {
    const answer = await vscode.window.showInputBox({
        title, prompt, value, ignoreFocusOut: true,
        validateInput: text => valid(text.trim()) ? undefined : 'Check the requested format.'
    });
    if (answer === undefined) return;
    if (!valid(answer.trim())) throw Error();
    return answer.trim();
}

async function signIn(scope: string, config: MicrosoftConfig, signal: AbortSignal, expected?: Account) {
    signal.throwIfAborted();
    const result = await vscode.authentication.getSession('microsoft', microsoftScopes(scope, config),
        { createIfNone: true, account: expected });
    signal.throwIfAborted();
    if (!result.accessToken || !result.account.id || (expected && expected.id !== result.account.id)) throw Error();
    return result;
}

async function selectIdentity(context: vscode.ExtensionContext, signal: AbortSignal, report: (phase: string) => void) {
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

async function authorize(config: SignIn, tenant: string, subscriptionId: string, signal: AbortSignal): Promise<Identity> {
    if (config.provider === 'azureCli') {
        if (config.subscriptionId !== subscriptionId.toLowerCase()) throw Error('Different subscription.');
        await cliToken(config, ingressScope, signal);
        return config;
    }
    const { account } = await signIn(ingressScope, { ...config, tenant }, signal);
    return { tenant, clientId: config.clientId, account: { id: account.id, label: account.label } };
}

// The two read-only requests have fixed origins. Never follow redirects with a bearer.
async function read<T>(url: string, scope: string, identity: Identity, signal: AbortSignal): Promise<T> {
    const token = identity.provider === 'azureCli' ? (await cliToken(identity, scope, signal)).token :
        (await signIn(scope, identity, signal, identity.account)).accessToken;
    const reply = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    });
    if (!reply.ok) throw Error();
    return await reply.json() as T;
}

async function management(group: Group, identity: Identity, signal: AbortSignal) {
    if (identity.provider === 'azureCli') {
        if (group.subscriptionId.toLowerCase() !== identity.subscriptionId) throw Error();
        await cliToken(identity, DATA_PLANE_SCOPE, signal);
    } else await signIn(DATA_PLANE_SCOPE, identity, signal, identity.account);
    // Use each SDK request's cancellation deadline. Rollback must keep working
    // even after the caller cancels the original provisioning operation.
    return createProvisioner({
        async getToken(request, options) {
            const scopes = Array.isArray(request) ? request : [request];
            if (scopes.length !== 1 || scopes[0] !== DATA_PLANE_SCOPE || options?.abortSignal?.aborted) throw Error();
            if (identity.provider === 'azureCli') {
                const abort = options?.abortSignal;
                return cliToken(identity, DATA_PLANE_SCOPE, abort instanceof AbortSignal ? abort : AbortSignal.timeout(45_000));
            }
            const session = await vscode.authentication.getSession('microsoft', microsoftScopes(DATA_PLANE_SCOPE, identity),
                { account: identity.account, silent: true });
            if (!session?.accessToken || session.account.id !== identity.account.id || options?.abortSignal?.aborted) throw Error();
            // VS Code owns renewal and does not expose an expiry. Disable SDK caching.
            return { token: session.accessToken, expiresOnTimestamp: Date.now() };
        }
    }, group);
}

async function network(info: GroupInfo): Promise<Route | undefined> {
    const { publicNetworkAccess, environmentId, defaultDomain } = info.properties;
    if ((publicNetworkAccess ?? 'Enabled') === 'Enabled' && !environmentId && !defaultDomain) return { network: 'public' };
    if (publicNetworkAccess !== 'Disabled' || !environmentId || !defaultDomain) throw Error();
    const ip = await input('Approved private ingress IPv4 address for this group', privateIp);
    if (!ip) return;
    const vnetConnection = await input('Existing sandbox VNet connection name', s => /^[a-z0-9][a-z0-9-]{0,62}$/i.test(s));
    if (vnetConnection) return { network: 'private', domain: defaultDomain, ip, vnetConnection };
}

async function inference(info: GroupInfo, route: Route): Promise<Foundry | false | undefined> {
    const ids = Object.keys(info.identity?.userAssignedIdentities ?? {});
    if (!ids.length) return false;
    const selected = await vscode.window.showQuickPick([
        { label: 'No model registration', description: 'Deny runtime egress', id: '' },
        ...ids.map(id => ({ label: 'Foundry via ' + id.split('/').at(-1), description: id, id }))
    ], { title: 'Optional inference with an existing managed identity' });
    if (!selected) return;
    if (!selected.id) return false;
    const account = await input('Existing Foundry account with a gpt-5-nano deployment', s => /^[a-z][a-z0-9]{2,40}$/.test(s));
    if (!account) return;
    const foundry: Foundry = { account, identityResourceId: selected.id };
    if (route.network === 'private') {
        foundry.privateIp = await input('Approved private Foundry IPv4 address', privateIp);
        if (!foundry.privateIp) return;
    }
    return foundry;
}

export function aca(context: vscode.ExtensionContext): SandboxProvider {
    return {
        async prepare(signal, report) {
            const config = await selectIdentity(context, signal, report);
            if (!config) return;
            const tenant = config.tenant ?? await input('Microsoft Entra tenant ID (GUID)', s => guid.test(s));
            if (!tenant) return;
            const path = await input('Existing East US 2 sandbox group resource ID', s => resource.test(s));
            if (!path) return;
            const [, subscriptionId, resourceGroup, sandboxGroup] = resource.exec(path)!;
            if (!guid.test(subscriptionId) || resourceGroup.endsWith('.') || !/^[a-z0-9]/i.test(sandboxGroup)) throw Error();
            const group = { subscriptionId, resourceGroup, sandboxGroup };
            report(config.provider === 'azureCli' ? 'checking Azure CLI sign-in and subscription for ACA ingress' :
                'checking Microsoft sign-in for ACA ingress');
            const identity = await authorize(config, tenant, subscriptionId, signal);
            const label = identity.provider === 'azureCli' ? identity.user + ' (Azure CLI)' : identity.account.label;
            // The Microsoft provider account ID is not the tenant-local object ID, especially for guests.
            report('checking the signed-in user with Microsoft Graph');
            const me = await read<{ id: string }>('https://graph.microsoft.com/v1.0/me?$select=id',
                'https://graph.microsoft.com/User.Read', identity, signal);
            if (!guid.test(me.id)) throw Error();
            const developer = { tenantId: tenant, objectId: me.id };
            report('verifying the East US 2 sandbox group and network');
            const info = await read<GroupInfo>('https://management.azure.com' + path + '?api-version=2026-07-01',
                'https://management.azure.com/.default', identity, signal);
            if (info.id.toLowerCase() !== path.toLowerCase() || info.location !== 'eastus2' ||
                info.properties.provisioningState !== 'Succeeded') throw Error();
            const route = await network(info);
            if (!route) return;
            const model = await inference(info, route);
            if (model === undefined) return;
            const foundry = model || undefined;
            validatePlan(group, developer, route, foundry);
            report('authorizing sandbox management');
            const api = await management(group, identity, signal);
            const description = resourceGroup + ' / ' + sandboxGroup;
            return {
                approve: route.network === 'public' ? 'Create with public ingress' : 'Create with private ingress',
                detail: [
                    'East US 2 · ' + description + '\nSubscription ' + subscriptionId,
                    'Entra-protected ' + route.network + ' port 8080 for ' + label +
                        '\nTenant ' + tenant + ' · Object ' + me.id,
                    'New /workspace · 2 vCPUs · 4 GiB · Suspend after 15 minutes idle · Delete after one hour.',
                    'Setup downloads a pinned Microsoft image and VS Code Agent Host.',
                    foundry ? 'Allow Foundry Responses for ' + foundry.account + ' via ' + foundry.identityResourceId :
                        'No model registration. Runtime egress is denied.'
                ].join('\n'),
                async create(hooks) {
                    await api.provision({
                        route, developer, foundry, signal: hooks.signal, rolledBack: hooks.rolledBack,
                        progress: phase => hooks.report(phase),
                        checkpoint: owner => hooks.checkpoint({ identity, owner } satisfies Recovery,
                            description + ' · ' + (owner.sandboxId ?? owner.label) + ' · Subscription ' + subscriptionId),
                        saveKey: (assignment, key) => hooks.saveKey({ assignment, foundryAccount: foundry?.account }, key, identity)
                    });
                }
            };
        },
        async remove(recovery, signal) {
            const { identity, owner } = recovery as Recovery;
            if (!guid.test(identity.tenant) || (identity.provider !== 'azureCli' && !identity.account.id) || owner.labelKey !== undefined ||
                (owner.sandboxId !== undefined && !guid.test(owner.sandboxId))) throw Error();
            const { subscriptionId, resourceGroup, sandboxGroup } = owner;
            const api = await management({ subscriptionId, resourceGroup, sandboxGroup }, identity, signal);
            await api.remove(owner, signal);
        }
    };
}
