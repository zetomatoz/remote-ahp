import vscode = require('vscode');
import { isIPv4 } from 'node:net';
import { createProvisioner, DATA_PLANE_SCOPE, validatePlan, type Group, type Foundry,
    groupRegion, loadProfile, loadProject, ProjectError, resolveMachine, runtimeConfig, workloadIdentities, type Profile, type Ownership, type Route } from '@remote-ahp/aca-provisioning';
import { ingressScope } from '@remote-ahp/core';
import { accountKey, guid, microsoftScopes, type MicrosoftConfig, type SandboxIdentity as Identity, type SignIn } from '../authentication';
import { azureDevOpsScope, cliAccount, cliToken } from '../azureCli';
import type { SandboxDefaults, SandboxProvider } from '../sandboxes';

type Account = vscode.AuthenticationSessionAccountInformation;
interface Recovery { identity: Identity; owner: Ownership }
interface GroupInfo {
    id: string;
    location: string;
    properties: { provisioningState: string; managementEndpoint?: string; publicNetworkAccess?: string; environmentId?: string; defaultDomain?: string };
    identity?: { userAssignedIdentities?: Record<string, unknown> };
}

const resource = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/([a-z0-9_.-]{1,90})\/providers\/Microsoft\.App\/sandboxGroups\/([a-z0-9-]{1,63})$/i;
const privateIp = (ip: string) => isIPv4(ip) && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
const connectionName = (name: string) => /^[a-z0-9][a-z0-9-]{0,62}$/i.test(name);
const accountName = (name: string) => /^[a-z][a-z0-9]{2,40}$/.test(name);
const title = 'Azure Container Apps Sandboxes';

function groupId(path: string) {
    const match = resource.exec(path);
    return !!match && guid.test(match[1]) && !match[2].endsWith('.') && connectionName(match[3]);
}

function invalidDefault(reason: string) {
    void vscode.window.showErrorMessage(reason + ' Choose Configure Sandbox Defaults... or Create with Other Settings... in Sandboxes.');
    return undefined;
}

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

async function network(info: GroupInfo, connection?: string): Promise<Route | undefined> {
    const { publicNetworkAccess, environmentId, defaultDomain } = info.properties;
    if ((publicNetworkAccess ?? 'Enabled') === 'Enabled' && !environmentId && !defaultDomain) {
        return { network: 'public', vnetConnection: connection };
    }
    if (publicNetworkAccess !== 'Disabled' || !environmentId || !defaultDomain) throw Error();
    const ip = await input('This group is private. Enter the required ingress IPv4 address from your network administrator.', privateIp);
    if (!ip) return;
    const vnetConnection = connection ?? await input('Outbound VNet connection name. Leave blank if none is needed.',
        value => !value || connectionName(value));
    if (vnetConnection !== undefined) return { network: 'private', domain: defaultDomain, ip, vnetConnection: vnetConnection || undefined };
}

async function inference(info: GroupInfo, route: Route, defaults: SandboxDefaults, deployment: string): Promise<Foundry | false | undefined> {
    const ids = Object.keys(info.identity?.userAssignedIdentities ?? {});
    let identityResourceId: string;
    if (defaults.managedIdentity) {
        const name = defaults.managedIdentity.toLowerCase();
        const matches = ids.filter(id => id.toLowerCase() === name || id.toLowerCase().split('/').at(-1) === name);
        if (matches.length !== 1) return invalidDefault('The managed identity must match exactly one identity attached to this group. Use its full resource ID if names repeat.');
        identityResourceId = matches[0];
    } else {
        if (!ids.length) return defaults.foundryAccount ?
            invalidDefault('The default Foundry account requires a managed identity attached to this group.') : false;
        const selected = await vscode.window.showQuickPick([
            { label: 'No model registration', description: 'Skip Foundry access', id: '' },
            ...ids.map(id => ({ label: 'Foundry via ' + id.split('/').at(-1), description: id, id }))
        ], { title: 'Optional inference with an existing managed identity' });
        if (!selected) return;
        if (!selected.id) return false;
        identityResourceId = selected.id;
    }
    const account = defaults.foundryAccount ?? await input('Existing Foundry account with a ' + deployment + ' deployment', accountName);
    if (!account) return;
    const foundry: Foundry = { account, identityResourceId };
    if (route.network === 'private') {
        foundry.privateIp = await input('Approved private Foundry IPv4 address', privateIp);
        if (!foundry.privateIp) return;
    }
    return foundry;
}

export function aca(context: vscode.ExtensionContext): SandboxProvider {
    return {
        async prepare(signal, report, defaults) {
            if ((defaults.groupResourceId || defaults.foundryAccount || defaults.managedIdentity || defaults.vnetConnection) && !groupId(defaults.groupResourceId ?? '')) {
                return invalidDefault('Sandbox defaults require the full resource ID of an existing sandbox group.');
            }
            if (defaults.foundryAccount && !accountName(defaults.foundryAccount)) return invalidDefault('Enter a valid Foundry account name.');
            if (defaults.vnetConnection && !connectionName(defaults.vnetConnection)) return invalidDefault('Enter a valid VNet connection name.');
            async function signInForGroup() {
                const config = await selectIdentity(context, signal, report);
                if (!config) return;
                const tenant = config.tenant ?? await input('Microsoft Entra tenant ID (GUID)', s => guid.test(s));
                if (!tenant) return;
                const path = defaults.groupResourceId ?? await input('Existing sandbox group resource ID', groupId);
                if (!path) return;
                const [, subscriptionId, resourceGroup, sandboxGroup] = resource.exec(path)!;
                report(config.provider === 'azureCli' ? 'checking Azure CLI sign-in and subscription for ACA ingress' :
                    'checking Microsoft sign-in for ACA ingress');
                const identity = await authorize(config, tenant, subscriptionId, signal);
                const label = identity.provider === 'azureCli' ? identity.user + ' (Azure CLI)' : identity.account.label;
                return { tenant, path, subscriptionId, resourceGroup, sandboxGroup, identity, label };
            }
            let selected: ReturnType<typeof signInForGroup> | undefined;
            const account = () => selected ??= signInForGroup();
            let approvedRepo: string | undefined;
            let cancelled = false;
            async function azureRepos(repository: string, request: AbortSignal) {
                const selected = await account();
                if (!selected) { cancelled = true; throw Error(); }
                const { identity, label } = selected;
                const initial = !approvedRepo;
                if (initial) {
                    const action = 'Read repository';
                    if (await vscode.window.showWarningMessage('Read this Azure Repos project as ' + label + '?', {
                        modal: true, detail: repository + '\n\nRead the revision and project configuration for preview. ' +
                            'Creating the sandbox requires a separate confirmation. The Azure DevOps token stays on this computer.'
                    }, action) !== action) { cancelled = true; throw Error(); }
                    approvedRepo = repository;
                    report('reading Azure Repos with the selected account');
                }
                request.throwIfAborted();
                if (approvedRepo !== repository) throw Error();
                if (identity.provider === 'azureCli') return (await cliToken(identity, azureDevOpsScope, request)).token;
                if (initial) return (await signIn(azureDevOpsScope, identity, request, identity.account)).accessToken;
                const session = await vscode.authentication.getSession('microsoft', microsoftScopes(azureDevOpsScope, identity),
                    { account: identity.account, silent: true });
                request.throwIfAborted();
                if (!session || session.account.id !== identity.account.id) throw Error();
                return session.accessToken;
            }
            let profile: Profile = { environment: {}, files: {} };
            const project = defaults.workspaceProfile ?? defaults.workspaceDirectory ?? defaults.workspaceGit;
            if (project) {
                report('reviewing the source and development container');
                try {
                    profile = defaults.workspaceProfile ? await loadProfile(defaults.workspaceProfile, signal, azureRepos) :
                        await loadProject(defaults.workspaceDirectory ? { directory: defaults.workspaceDirectory } : { git: project }, signal, azureRepos);
                } catch (error) {
                    signal.throwIfAborted();
                    if (cancelled) return;
                    void vscode.window.showErrorMessage(error instanceof ProjectError ? error.message :
                        'Invalid sandbox profile. Check the local path, supported devcontainer.json fields and file list.');
                    return;
                }
            }
            const { environment: env, files } = profile;
            const machine = resolveMachine(profile.manifest, env.diskImage);
            if (machine.vnet && machine.vnet !== defaults.vnetConnection) {
                return invalidDefault('The manifest requests a VNet connection that does not match the approved group setting.');
            }
            const deployment = env.model?.deployment ?? 'gpt-5-nano';
            const signedIn = await account();
            if (!signedIn) return;
            const { tenant, path, subscriptionId, resourceGroup, sandboxGroup, identity, label } = signedIn;
            // The Microsoft provider account ID is not the tenant-local object ID, especially for guests.
            report('checking the signed-in user with Microsoft Graph');
            const personal = env.git?.author === 'developer';
            const me = await read<{ id: string; displayName: string; mail?: string; userPrincipalName: string }>(
                'https://graph.microsoft.com/v1.0/me?$select=' + (personal ? 'id,displayName,mail,userPrincipalName' : 'id'),
                'https://graph.microsoft.com/User.Read', identity, signal);
            if (!guid.test(me.id)) throw Error();
            const developer = { tenantId: tenant, objectId: me.id };
            const caller = personal ? { name: me.displayName, email: me.mail ?? me.userPrincipalName } : undefined;
            const runtime = runtimeConfig(env, caller);
            report('verifying the sandbox group and network');
            const info = await read<GroupInfo>('https://management.azure.com' + path + '?api-version=2026-07-01',
                'https://management.azure.com/.default', identity, signal);
            if (info.id.toLowerCase() !== path.toLowerCase() || info.properties.provisioningState !== 'Succeeded') throw Error();
            const region = groupRegion(info.location, info.properties.managementEndpoint);
            const group = { subscriptionId, resourceGroup, sandboxGroup, region };
            const attached = Object.keys(info.identity?.userAssignedIdentities ?? {}).map(id => id.toLowerCase());
            if (workloadIdentities(env).some(id => !attached.includes(id.toLowerCase()) ||
                id.split('/')[2].toLowerCase() !== subscriptionId.toLowerCase())) {
                return invalidDefault('The profile requires an identity attached to this group in this subscription.');
            }
            const route = await network(info, defaults.vnetConnection);
            if (!route) return;
            const model = await inference(info, route, defaults, deployment);
            if (model === undefined) return;
            const foundry = model || undefined;
            validatePlan(group, developer, route, foundry);
            report('authorizing sandbox management');
            const api = await management(group, identity, signal);
            const description = resourceGroup + ' / ' + sandboxGroup;
            const disk = 'name' in machine.disk ? machine.disk.name : machine.disk.id;
            const { cpu, memory, disk: capacity } = machine.resources;
            const idle = machine.interval % 60 ? machine.interval + ' idle seconds' : machine.interval / 60 + ' idle minutes';
            const reads = machine.rules.map(({ match }) => match.methods!.join('/') + ' https://' + match.host + (match.path ?? '/*'));
            const repo = env.git?.remote;
            const delivery = env.nuget?.azureArtifacts?.downloadHosts ?? [];
            const extraNetwork = !!(repo || env.checkout || reads.length || runtime.feeds.length);
            const source = runtime.image.split('@')[0].replace('mcr.microsoft.com/devcontainers/', '');
            const additions = project ? [
                'Disk ' + disk + ' · Container ' + source + ' · ' + Object.keys(files).length + ' local files',
                profile.sourceDirectory && 'Upload from ' + profile.sourceDirectory + ' (file list in Show details)',
                env.checkout && 'Read-only checkout of ' + env.checkout.git + ' (' + (env.checkout.ref ?? 'HEAD') +
                    ') at ' + env.checkout.commit + '\nOpen ' + runtime.projectFolder + ' in Agents.',
                approvedRepo && 'Azure Repos via ' + label + '. Git data passes through this computer to the sandbox. ' +
                    'No local checkout. The sandbox keeps the source and origin URL without your credential or ongoing Git access.',
                profile.devcontainerPath && 'Use ' + profile.devcontainerPath + ' in ' + runtime.projectFolder,
                ...reads,
                runtime.postCreateCommand && 'Run as ' + runtime.user + ': ' + JSON.stringify(runtime.postCreateCommand),
                runtime.repository && 'Git ' + repo!.access + ' · ' + runtime.repository,
                repo?.access === 'push' && 'Any process in this sandbox can push to this repository, including the setup command.',
                personal && 'Commit as ' + runtime.author.name + ' <' + runtime.author.email + '>',
                runtime.feeds.length && 'Allow NuGet reads from ' + [...runtime.feeds.map(url => new URL(url).hostname), ...delivery].join(', ')
            ].filter(Boolean).join('\n') : '';
            return {
                approve: route.network === 'public' ? 'Create with public ingress' : 'Create with private ingress',
                summary: [
                    sandboxGroup + ' · ' + region + ' · ' + Number.parseInt(cpu) / 1000 + ' vCPUs, ' +
                        Number.parseInt(memory) / 1024 + ' GiB' + (capacity ? ', ' + capacity + ' disk' : ''),
                    route.vnetConnection && 'Outbound VNet connection ' + route.vnetConnection,
                    (route.network === 'public' ? 'Public internet address.' : 'Private network only.') +
                        ' Entra allows only ' + label + '.',
                    additions,
                    foundry ? 'Allow requests to Foundry account ' + foundry.account + ' via ' + foundry.identityResourceId.split('/').at(-1) +
                        ' (' + deployment + ').' : extraNetwork ? 'No model registration.' : 'No model. Outbound traffic is blocked after setup.',
                    'Azure suspends after ' + idle + ' and deletes the sandbox one hour after creation. Disconnecting leaves it running.'
                ].filter(Boolean).join('\n\n'),
                detail: [
                    region + ' · ' + description + '\nSubscription ' + subscriptionId,
                    label + '\nTenant ' + tenant + '\nUser object ID ' + me.id,
                    (route.network === 'public' ? 'Public endpoint' : 'Private endpoint') +
                        ' on HTTPS 443 forwards to the sandbox listener on port 8080. Entra sign-in and the host key are required.',
                    route.vnetConnection && 'Outbound VNet connection ' + route.vnetConnection,
                    'Disk ' + disk + ' · ' + cpu + ', ' + memory + (capacity ? ', ' + capacity : '') +
                        '\n' + runtime.image + '\nAgent Host runs as ' + runtime.user + ' in ' + runtime.projectFolder + '.',
                    Object.keys(machine.labels).length && 'Labels ' + JSON.stringify(machine.labels),
                    'During setup the sandbox downloads the Microsoft container image and VS Code Agent Host.',
                    project && 'Source ' + project + '\nUploads ' + (Object.keys(files).join(', ') || 'no local files'),
                    additions,
                    'Git author ' + runtime.author.name + ' <' + runtime.author.email + '>',
                    runtime.feeds.join('\n'),
                    workloadIdentities(env).join('\n'),
                    repo?.provider === 'github' && 'GitHub group secret reference ' + repo.secretId + ' / ' + repo.secretKey,
                    foundry && 'Foundry Responses · ' + foundry.account + ' · ' + deployment + '\n' + foundry.identityResourceId,
                    'Other outbound traffic is blocked after setup.'
                ].filter(Boolean).join('\n\n'),
                async create(hooks) {
                    await api.provision({
                        route, developer, foundry, ...profile, caller, azureRepos: approvedRepo ? azureRepos : undefined, signal: hooks.signal, rolledBack: hooks.rolledBack,
                        progress: phase => hooks.report(phase),
                        checkpoint: owner => hooks.checkpoint({ identity, owner } satisfies Recovery,
                            description + ' · ' + (owner.sandboxId ?? owner.label) + ' · Subscription ' + subscriptionId),
                        saveKey: (assignment, key) => hooks.saveKey({ assignment, foundryAccount: foundry?.account,
                            foundryModel: foundry && env.model }, key, identity)
                    });
                }
            };
        },
        async remove(recovery, signal) {
            const { identity, owner } = recovery as Recovery;
            if (!guid.test(identity.tenant) || (identity.provider !== 'azureCli' && !identity.account.id) || owner.labelKey !== undefined ||
                (owner.sandboxId !== undefined && !guid.test(owner.sandboxId))) throw Error();
            const { subscriptionId, resourceGroup, sandboxGroup, region } = owner;
            const api = await management({ subscriptionId, resourceGroup, sandboxGroup, region }, identity, signal);
            await api.remove(owner, signal);
        }
    };
}
