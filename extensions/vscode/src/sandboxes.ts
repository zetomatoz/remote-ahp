import vscode = require('vscode');
import { randomUUID } from 'node:crypto';
import { resolveHost, validateSecret } from '@remote-ahp/core';
import { secretKey, type SandboxIdentity } from './authentication';
import type { Host } from './bridge';
import type { Assignment } from './importWorkspace';

// Providers own platform prompts, authorization, provisioning and rollback. Only
// built-in modules can receive the callbacks. Never load code from a workspace.
export interface SandboxProvider {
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
interface Adapter {
    id: string;
    name: string;
    settings: string[];
    load(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): SandboxProvider;
}

const providers: Adapter[] = [
    {
        id: 'aca', name: 'Azure Container Apps',
        settings: ['groupResourceId', 'foundryAccount', 'managedIdentity', 'vnetConnection', 'workspaceProfile'],
        load(context) {
            const module: typeof import('./sandboxes/aca') = require('./sandboxes/aca.js');
            return module.aca(context);
        }
    }
];

function enterprise(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration) {
    const module: typeof import('./sandboxes/enterprise') = require('./sandboxes/enterprise.js');
    return module.enterprise(context, config);
}
const managed = { id: 'enterprise', name: 'Enterprise', settings: [], load: enterprise };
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
    return records(context).flatMap(({ entry }) => entry.host ?? []);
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

function creationChoices(adapter: Adapter, config: vscode.WorkspaceConfiguration) {
    const defaults: Record<string, string> = {};
    for (const key of adapter.settings) {
        // Workspace and folder settings must never choose a billable destination or inference identity.
        const value = config.inspect<unknown>('sandboxes.' + adapter.id + '.' + key)?.globalValue;
        if (typeof value === 'string' && value.trim()) defaults[key] = value.trim();
    }
    const manual = { description: adapter.name, adapter, defaults: {} };
    if (!Object.keys(defaults).length) return [{ ...manual, label: 'Create Sandbox...' }];
    return [
        { ...manual, label: 'Create Sandbox...', description: adapter.name + ' · Use defaults', defaults },
        { ...manual, label: 'Create with Other Settings...' }
    ];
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

async function create(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration, adapter: Adapter, defaults: SandboxDefaults,
    connectionHint: string, taken: Set<string>, signal: AbortSignal,
    report: (message: string) => void) {
    const validate = (name: string) => !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ?
        'Use 1–63 lowercase letters, numbers or hyphens starting with a letter or number.' :
        taken.has(name) ? 'That name is already in use.' : undefined;
    const name = await vscode.window.showInputBox({
        title: 'Create Sandbox', prompt: 'Name to show in Connect to Host', validateInput: validate,
        value: adapter.id + '-' + randomUUID().slice(0, 8)
    });
    if (!name || validate(name)) return;
    const plan = await adapter.load(context, config).prepare(signal, report, defaults);
    if (!plan || !await confirm(name, plan, signal)) return;
    signal.throwIfAborted();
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
export async function enterpriseGit(context: vscode.ExtensionContext, namespace: string, signal: AbortSignal,
    selected?: string) {
    try {
        const entries = records(context).filter(({entry}) => entry.provider === managed.id);
        if (!entries.length) {
            void vscode.window.showInformationMessage('Create an Enterprise sandbox in Sandboxes first.');
            return;
        }
        const id = selected ?? (await vscode.window.showQuickPick(entries.map(({id, entry}) =>
            ({label: entry.name, detail: entry.description, id})), { title: 'Enterprise Git Access' }))?.id;
        if (!id) return;
        const entry = context.globalState.get<SandboxRecord>(id);
        if (entry?.provider !== managed.id) return;
        // A forgotten key or incomplete deletion must still permit revocation.
        await enterprise(context, vscode.workspace.getConfiguration(namespace)).access(entry.name, entry.recovery, !!entry.host, signal);
    } catch {
        void vscode.window.showErrorMessage('Git access unconfirmed. Check the original gateway and account, then retry or revoke access in Enterprise Git Access.');
    }
}

export async function sandboxes(context: vscode.ExtensionContext, others: Host[], controller: AbortController,
    client: { namespace: string; connectionHint: string }, createIssue?: string): Promise<SandboxHost | undefined> {
    const all = records(context);
    const config = vscode.workspace.getConfiguration(client.namespace);
    const mode = config.inspect<string>('sandboxes.mode')?.globalValue ?? 'direct';
    const direct = mode === 'direct' ? providers : [];
    const items = [
        ...direct.flatMap(adapter => creationChoices(adapter, config)),
        ...(mode === 'enterprise' ? [
            { label: 'Create Enterprise Sandbox...', description: 'Use the approved image and repository', adapter: managed, defaults: {} },
            { label: 'Connect Enterprise Git...', description: 'Link your developer account in Credential Manager', link: true }
        ] : []),
        ...all.map(({id, entry}) => ({ label: entry.name, description: entry.host ? 'Provisioned' : 'Cleanup required',
            detail: entry.description, id, entry })),
        { label: 'Configure Sandbox Defaults...', settings: true },
        ...direct.flatMap(adapter => {
            const base = { adapter, defaults: creationChoices(adapter, config)[0].defaults };
            return [
                { ...base, label: 'Create from File...', description: 'remote-ahp.yaml, devcontainer.json or sandbox.json', from: 'file' },
                { ...base, label: 'Create from Folder...', description: 'Review and upload a local project snapshot', from: 'folder' },
                { ...base, label: 'Create from Git...', description: 'Check out Azure Repos or public GitHub in the sandbox', from: 'git' }
            ];
        })
    ];
    const choice = await vscode.window.showQuickPick(items, { title: 'Sandboxes', placeHolder: 'Create or manage a sandbox in this profile' });
    if (!choice) return;
    const { signal } = controller;
    let phase = 'checking the platform and sign-in';
    try {
        signal.throwIfAborted();
        if ('settings' in choice) {
            await vscode.commands.executeCommand('workbench.action.openSettings', client.namespace + '.sandboxes');
            return;
        }
        if ('link' in choice) {
            phase = 'connecting Enterprise Git';
            await enterprise(context, config).link(signal);
            return;
        }
        if ('adapter' in choice) {
            if (createIssue) {
                void vscode.window.showErrorMessage(createIssue);
                return;
            }
            const taken = new Set([...others.map(host => host.target), ...all.map(({entry}) => entry.name)]);
            let defaults: SandboxDefaults = choice.defaults;
            if ('from' in choice) {
                if (choice.from === 'git') {
                    const url = await vscode.window.showInputBox({ title: 'Create from Git',
                        prompt: 'Azure Repos or public GitHub HTTPS URL without credentials. Use remote-ahp.yaml for a ref or subdirectory.',
                        placeHolder: 'https://dev.azure.com/org/project/_git/repo', ignoreFocusOut: true });
                    if (!url?.trim()) return;
                    defaults = { ...defaults, workspaceProfile: undefined, workspaceGit: url.trim() };
                } else {
                    const folder = choice.from === 'folder';
                    const files = await vscode.window.showOpenDialog({
                        title: folder ? 'Select the project folder to upload' : 'Select a trusted Remote AHP or Dev Container file',
                        canSelectMany: false, canSelectFolders: folder, canSelectFiles: !folder,
                        filters: folder ? undefined : { 'Workspace profiles': ['yaml','yml','json','jsonc'] }
                    });
                    if (!files?.length || files[0].scheme !== 'file') return;
                    defaults = folder ? { ...defaults, workspaceProfile: undefined, workspaceDirectory: files[0].fsPath } :
                        { ...defaults, workspaceProfile: files[0].fsPath };
                }
            }
            return await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification, title: 'Create Sandbox', cancellable: true
            }, async (progress, token) => {
                const subscription = token.onCancellationRequested(() => controller.abort());
                try {
                    return await create(context, config, choice.adapter, defaults, client.connectionHint, taken, signal, message => {
                        phase = message;
                        progress.report({ message });
                    });
                } finally { subscription.dispose(); }
            });
        }
        const { id, entry } = choice;
        const remove = 'Delete Sandbox...';
        const git = 'Manage Git Access...';
        const actions = entry.provider === managed.id ? ['Connect', git, remove] : ['Connect', remove];
        const operation = await vscode.window.showQuickPick(entry.host ? actions : [remove],
            { title: 'Manage ' + entry.name, placeHolder: entry.host ? client.connectionHint : entry.description });
        if (!operation) return;
        if (operation === 'Connect') return entry.host;
        if (operation === git) {
            await enterpriseGit(context, client.namespace, signal, id);
            return;
        }
        const action = 'Delete Sandbox';
        const approved = await vscode.window.showWarningMessage('Delete sandbox “' + entry.name + '”?', {
            modal: true, detail: entry.description + '\nThis deletes the remote workspace and unsaved work, then removes the local key and assignment.'
        }, action);
        if (approved !== action) return;
        signal.throwIfAborted();
        phase = 'removing the sandbox';
        const adapter = [...providers, managed].find(candidate => candidate.id === entry.provider);
        if (!adapter) throw Error();
        const provider: SandboxProvider = adapter.load(context, config);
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
