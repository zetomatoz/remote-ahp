import vscode = require('vscode');
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { resolveHost, validateSecret } from '@remote-ahp/core';
import { secretKey, type SandboxIdentity } from './authentication';
import type { Host } from './bridge';
import type { Assignment } from './importWorkspace';
import type { SandboxRegistration } from './sandboxAdapters';
import { registry } from './registry.js';

// Providers own platform prompts, authorization, provisioning and rollback. Only
// built-in modules can receive the callbacks. Never load code from a workspace.
export interface SandboxAdapter {
    prepare(signal: AbortSignal, report: (phase: string) => void, defaults: SandboxDefaults): Promise<SandboxPlan | undefined>;
    validate?(recovery: unknown): void;
    remove(recovery: unknown, signal: AbortSignal): Promise<void>;
}
export interface SandboxPlan {
    summary: string;
    detail: string;
    approve: string;
    create(hooks: {
        signal: AbortSignal;
        report: (message: string) => void;
        checkpoint: (recovery: object, description: string) => Promise<void>;
        saveKey: (host: { assignment: NonNullable<Host['assignment']>; foundryAccount?: string; foundryModel?: Host['foundryModel'] } |
            { target: string; auth: 'token' | 'bearer' }, key: string,
            identity?: SandboxIdentity) => Promise<void>;
        rolledBack: () => Promise<void>;
    }): Promise<void>;
}

export type SandboxDefaults = Readonly<Record<string, string | undefined>>;

function gitProvider(entry: SandboxRecord) {
    const provider = registry.find(entry.provider);
    return provider?.mode === 'managed' && provider.git?.supports(entry.recovery) ? provider : undefined;
}

export function hasOpenShell(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration) {
    return context.extension?.packageJSON?.remoteAhpEnterprise !== undefined ||
        config.inspect<unknown>('openShell')?.globalValue !== undefined;
}

export function policy(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration) {
    const mode = config.inspect<unknown>('sandboxes.mode')?.globalValue;
    const allow = config.inspect<unknown>('sandboxes.allowDirect')?.globalValue;
    const allowDirect = allow === undefined || allow === true;
    if (mode === 'direct') return allowDirect ? 'direct' : 'blocked';
    if (mode === 'managed' || mode === 'enterprise') return 'managed';
    if (mode === 'openshell') return 'openshell';
    if (mode !== undefined) return 'blocked';
    if (hasOpenShell(context, config)) return 'openshell';
    // Retain the gateway for existing Managed profiles, including incomplete ones.
    if (registry.providers.some(adapter => adapter.mode === 'managed' && adapter.hasSettings(config))) return 'managed';
    return allowDirect ? 'offer' : 'openshell';
}

function directOptions(config: vscode.WorkspaceConfiguration) {
    return registry.providers.filter(adapter => adapter.mode === 'direct').map(adapter => {
        const { primary, sources } = adapter.choices(config);
        return {
            primary: primary.map(item => ({ ...item, adapter })),
            sources: sources.map(item => ({ ...item, adapter }))
        };
    });
}

const prefix = 'remote-ahp.sandbox.v1.';
interface SandboxRecord {
    name: string;
    provider: string;
    description: string;
    recovery: object;
    savedKey?: string;
    host?: SandboxHost;
}
export interface SandboxHost extends Assignment {
    recordId: string;
    name: string;
    identity?: SandboxIdentity;
}

// Give each operation its own journal entry so a second window cannot replace
// another operation's recovery state by writing a stale array of sandboxes.
function records(context: vscode.ExtensionContext) {
    return context.globalState.keys().filter(key => key.startsWith(prefix)).map(id =>
        ({ id, entry: context.globalState.get<SandboxRecord>(id)! }));
}

export function sandboxHosts(context: vscode.ExtensionContext) {
    return records(context).flatMap(({ entry }) => registry.find(entry.provider) && entry.host ? [entry.host] : []);
}

// Only a saved assignment can opt in. Keep the provider lazy until the first turn.
export function sandboxTurnCheck(context: vscode.ExtensionContext, namespace: string, host: SandboxHost) {
    if (!host.foundryAccount) return;
    const entry = context.globalState.get<SandboxRecord>(host.recordId);
    if (!entry || entry.savedKey !== host.savedKey || !isDeepStrictEqual(entry.host, host)) throw Error();
    const adapter = registry.find(entry.provider);
    if (adapter?.mode !== 'managed' || !adapter.inference?.requiresTurnCheck?.(entry.recovery)) return;
    const original = structuredClone(entry);
    return async (signal: AbortSignal) => {
        signal.throwIfAborted();
        if (!isDeepStrictEqual(context.globalState.get(host.recordId), original)) throw Error();
        const provider = adapter.load(context, vscode.workspace.getConfiguration(namespace));
        if (!provider.checkInference) throw Error();
        await provider.checkInference(original.host!, original.recovery, signal);
        signal.throwIfAborted();
        if (!isDeepStrictEqual(context.globalState.get(host.recordId), original)) throw Error();
        // A machine setting may have changed while the gateway verified the connection.
        adapter.load(context, vscode.workspace.getConfiguration(namespace)).validate?.(original.recovery);
    };
}

export async function forgetSandboxKey(context: vscode.ExtensionContext, host: SandboxHost) {
    const current = context.globalState.get<SandboxRecord>(host.recordId);
    if (current?.host?.savedKey !== host.savedKey) throw Error();
    await context.secrets.delete(host.savedKey);
    // Still offer deletion of the remote resource after local credential removal.
    await context.globalState.update(host.recordId, { ...current, host: undefined, savedKey: undefined });
}

async function clear(context: vscode.ExtensionContext, id: string) {
    const key = context.globalState.get<SandboxRecord>(id)?.savedKey;
    if (key) await context.secrets.delete(key);
    await context.globalState.update(id, undefined);
}

async function confirm(name: string, plan: SandboxPlan, signal: AbortSignal) {
    const more = 'Show details';
    const back = 'Back to summary';
    while (!signal.aborted) {
        const action = await vscode.window.showWarningMessage('Create billable sandbox “' + name + '”?', {
            modal: true, detail: plan.summary + '\nVS Code saves the host key in Secret Storage so you can reconnect.'
        }, plan.approve, more);
        if (action === plan.approve) return true;
        if (action !== more || signal.aborted) return false;
        if (await vscode.window.showInformationMessage('Sandbox details for “' + name + '”', {
            modal: true, detail: plan.detail
        }, back) !== back) return false;
    }
    return false;
}

async function create(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration, adapter: SandboxRegistration, defaults: SandboxDefaults,
    connectionHint: string, taken: Set<string>, signal: AbortSignal,
    report: (message: string) => void, checkPolicy: () => void) {
    const validate = (name: string) => !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ?
        'Use 1–63 lowercase letters, numbers or hyphens starting with a letter or number.' :
        taken.has(name) ? 'That name is already in use.' : undefined;
    const name = await vscode.window.showInputBox({
        title: 'Create Sandbox', prompt: 'Name to show in Connect to Host', validateInput: validate,
        value: adapter.id + '-' + randomUUID().slice(0, 8)
    });
    if (!name || validate(name)) return;
    checkPolicy();
    const plan = await adapter.load(context, config).prepare(signal, report, defaults);
    if (!plan || !await confirm(name, plan, signal)) return;
    signal.throwIfAborted();
    checkPolicy();
    const id = prefix + randomUUID();
    let entry: SandboxRecord | undefined;
    let host: SandboxHost | undefined;
    await plan.create({
        signal, report,
        async checkpoint(recovery, description) {
            signal.throwIfAborted();
            entry = { name, provider: adapter.id, description, recovery };
            await context.globalState.update(id, entry);
        },
        async saveKey(connection, key, identity) {
            signal.throwIfAborted();
            const target = { target: name, ...connection };
            const destination = resolveHost(target);
            validateSecret(destination, key);
            const savedKey = secretKey(destination);
            // Persist a cleanup reference before storing the key. Only a fully
            // completed operation publishes the host to the connection picker.
            if (!entry || await context.secrets.get(savedKey) !== undefined) throw Error();
            entry = { ...entry, savedKey };
            await context.globalState.update(id, entry);
            await context.secrets.store(savedKey, key);
            host = { ...target, savedKey, name, recordId: id, identity };
        },
        rolledBack: () => clear(context, id)
    });
    signal.throwIfAborted();
    if (!host || !entry) throw Error();
    await context.globalState.update(id, { ...entry, host });
    const action = 'Connect';
    if (await vscode.window.showInformationMessage('Sandbox “' + name + '” is ready.', {
        modal: true, detail: connectionHint + '\n\nTo reconnect later, select “' + name + '” in Connect to Host.'
    }, action) === action) return host;
}

// Unlike provisioning and removal, time-limited Git access can be managed while
// the bridge is running. Always select an existing assignment in this profile.
export async function managedGit(context: vscode.ExtensionContext, namespace: string, signal: AbortSignal,
    selected?: string) {
    try {
        const entries = records(context).filter(({entry}) => gitProvider(entry));
        if (!entries.length) {
            void vscode.window.showInformationMessage('Create a Managed sandbox with Git access in Sandboxes first.');
            return;
        }
        const id = selected ?? (await vscode.window.showQuickPick(entries.map(({id, entry}) =>
            ({label: entry.name, detail: entry.description, id})), { title: 'Managed Git Access' }))?.id;
        if (!id) return;
        const entry = context.globalState.get<SandboxRecord>(id);
        if (!entry) return;
        const adapter = gitProvider(entry);
        if (!adapter) return;
        // A forgotten key or incomplete deletion must still permit revocation.
        const provider = adapter.load(context, vscode.workspace.getConfiguration(namespace));
        if (!provider.access) throw Error();
        await provider.access(entry.name, entry.recovery, !!entry.host, signal);
    } catch {
        void vscode.window.showErrorMessage('Git access unconfirmed. Check the original gateway and account, then retry or revoke access in Managed Git Access.');
    }
}

export async function sandboxes(context: vscode.ExtensionContext, others: Host[], controller: AbortController,
    client: { namespace: string; connectionHint: string }, createIssue?: string): Promise<SandboxHost | 'openshell' | undefined> {
    const all = records(context);
    const config = vscode.workspace.getConfiguration(client.namespace);
    const mode = policy(context, config);
    const direct = mode === 'direct' ? directOptions(config) : [];
    const managed = mode === 'managed' ? registry.providers.filter(adapter => adapter.mode === 'managed') : [];
    const describe = (label: string, description: string) => managed.length > 1 ? label + ' · ' + description : description;
    const items = [
        ...(mode === 'openshell' || mode === 'offer' ? [{
            label: 'Connect to OpenShell Sandbox', description: 'Sign in with Microsoft to open your personal workspace', openShell: true
        }] : []),
        ...direct.flatMap(options => options.primary),
        ...managed.flatMap(adapter => [
            { label: 'Create Managed Sandbox...', description: describe(adapter.label, adapter.createDescription), adapter, defaults: {} },
            ...(adapter.git?.linkDescription ? [{ label: 'Connect Managed Git...',
                description: describe(adapter.label, adapter.git.linkDescription), link: adapter, action:'link' as const, service:'Git' }] : []),
            ...(adapter.inference && adapter.hasSettings(config) ? [{ label: 'Connect Managed ' + adapter.inference.name + '...',
                description: describe(adapter.label, adapter.inference.linkDescription), link: adapter,
                action:'linkInference' as const, service:adapter.inference.name }] : [])
        ]),
        ...all.map(({id, entry}) => ({ label: entry.name, description: entry.host ? 'Provisioned' : 'Cleanup required',
            detail: entry.description, id, entry })),
        { label: 'Configure Sandbox Defaults...', settings: true },
        ...direct.flatMap(options => options.sources),
        ...(mode === 'offer' ? [{ label: 'Use Direct Mode for This Setup...', fallback: true,
            description: 'No gateway configured. Use your own permissions without managed Git access.' }] : [])
    ];
    const selected = await vscode.window.showQuickPick(items, { title: 'Sandboxes', placeHolder: mode === 'blocked' ?
        'Creation disabled. Check Mode and Allow Direct in Configure Sandbox Defaults.' : 'Create or manage a sandbox in this profile' });
    if (!selected) return;
    const { signal } = controller;
    let phase = 'checking the platform and sign-in';
    try {
        signal.throwIfAborted();
        if ('openShell' in selected) return 'openshell';
        // The one-time choice is only reachable from a fresh picker. Never
        // retry in Direct after a rejected or failed operation.
        const choice = 'fallback' in selected ? await vscode.window.showQuickPick(
            directOptions(config).flatMap(options => [...options.primary, ...options.sources]),
            { title: 'Direct Mode for This Setup', placeHolder: 'Select a sandbox source. Your default remains OpenShell.' }
        ) : selected;
        if (!choice) return;
        signal.throwIfAborted();
        if ('settings' in choice) {
            await vscode.commands.executeCommand('workbench.action.openSettings', client.namespace + '.sandboxes');
            return;
        }
        if ('link' in choice && choice.link) {
            phase = 'connecting Managed ' + choice.service;
            const provider = choice.link.load(context, config);
            const link = provider[choice.action];
            if (!link) throw Error();
            await link.call(provider, signal);
            return;
        }
        if ('adapter' in choice) {
            if (createIssue) {
                void vscode.window.showErrorMessage(createIssue);
                return;
            }
            const taken = new Set([...others.map(host => host.target), ...all.map(({entry}) => entry.name)]);
            const checkPolicy = () => {
                if (mode !== policy(context, vscode.workspace.getConfiguration(client.namespace))) {
                    phase = 'checking changed sandbox settings. Reopen Sandboxes to review the mode';
                    throw Error();
                }
            };
            checkPolicy();
            const defaults = 'select' in choice && choice.select ? await choice.select(choice.defaults) : choice.defaults;
            if (!defaults) return;
            return await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification, title: 'Create Sandbox', cancellable: true
            }, async (progress, token) => {
                const subscription = token.onCancellationRequested(() => controller.abort());
                try {
                    return await create(context, config, choice.adapter, defaults, client.connectionHint, taken, signal, message => {
                        phase = message;
                        progress.report({ message });
                    }, checkPolicy);
                } finally { subscription.dispose(); }
            });
        }
        const { id, entry } = choice;
        const remove = 'Delete Sandbox...';
        const git = 'Managed Git Access...';
        const adapter = registry.find(entry.provider);
        if (!adapter) {
            void vscode.window.showErrorMessage('Original sandbox provider unavailable. Restore it to manage this workspace.');
            return;
        }
        const access = gitProvider(entry) ? [git] : [];
        const actions = entry.host ? ['Connect', ...access, remove] : [remove, ...access];
        const operation = await vscode.window.showQuickPick(actions,
            { title: 'Manage ' + entry.name, placeHolder: entry.host ? client.connectionHint : entry.description });
        if (!operation) return;
        if (operation === 'Connect') return entry.host;
        if (operation === git) {
            await managedGit(context, client.namespace, signal, id);
            return;
        }
        const action = 'Delete Sandbox';
        const approved = await vscode.window.showWarningMessage('Delete sandbox “' + entry.name + '”?', {
            modal: true, detail: entry.description + '\nThis deletes the remote workspace and unsaved work, then removes the local key and assignment.'
        }, action);
        if (approved !== action) return;
        signal.throwIfAborted();
        phase = 'removing the sandbox';
        const provider: SandboxAdapter = adapter.load(context, config);
        provider.validate?.(entry.recovery);
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Deleting sandbox' }, async () => {
            // An ambiguous delete must not leave a connectable alias. Keep its
            // recovery data and Secret Storage reference until absence is verified.
            await context.globalState.update(id, { ...entry, host: undefined });
            await provider.remove(entry.recovery, signal);
            await clear(context, id);
        });
        void vscode.window.showInformationMessage('Sandbox removal confirmed. Local assignment cleared.');
    } catch {
        const recovery = records(context).some(({ entry }) => !entry.host);
        const result = phase === 'removing the sandbox' ? 'Removal unconfirmed. Retry from Sandboxes.' :
            (signal.aborted ? 'Sandbox setup cancelled.' : 'Sandbox setup failed while ' + phase + '.') +
            (recovery ? ' Open Sandboxes to retry cleanup.' : '');
        void vscode.window.showErrorMessage(result);
    }
}
