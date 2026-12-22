import vscode = require('vscode');
import { randomUUID } from 'node:crypto';
import { resolveHost, validateSecret } from '@remote-ahp/core';
import { secretKey, type MicrosoftConfig } from './authentication';
import type { Host } from './bridge';
import type { Assignment } from './importWorkspace';

// Providers own platform prompts, authorization, provisioning and rollback. Only
// built-in modules can receive the callbacks. Never load code from a workspace.
export interface SandboxProvider {
    prepare(signal: AbortSignal, report: (phase: string) => void): Promise<SandboxPlan | undefined>;
    remove(recovery: unknown, signal: AbortSignal): Promise<void>;
}
export interface SandboxPlan {
    detail: string;
    approve: string;
    create(hooks: {
        signal: AbortSignal;
        report: (message: string) => void;
        checkpoint: (recovery: object, description: string) => Promise<void>;
        saveKey: (host: { assignment: NonNullable<Host['assignment']>; foundryAccount?: string } |
            { target: string; auth: 'token' | 'bearer' }, key: string,
            identity?: MicrosoftConfig & { account: vscode.AuthenticationSessionAccountInformation }) => Promise<void>;
        rolledBack: () => Promise<void>;
    }): Promise<void>;
}

interface Adapter {
    id: string;
    name: string;
    load(context: vscode.ExtensionContext): SandboxProvider;
}

const providers: Adapter[] = [
    { id: 'aca', name: 'Azure Container Apps', load: context => {
        const module: typeof import('./sandboxes/aca') = require('./sandboxes/aca.js');
        return module.aca(context);
    } }
];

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
    identity?: MicrosoftConfig & { account: vscode.AuthenticationSessionAccountInformation };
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

async function create(context: vscode.ExtensionContext, adapter: Adapter, taken: Set<string>, signal: AbortSignal,
    report: (message: string) => void) {
    const validate = (name: string) => !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ?
        'Use 1–63 lowercase letters, numbers or hyphens starting with a letter or number.' :
        taken.has(name) ? 'That name is already in use.' : undefined;
    const name = await vscode.window.showInputBox({
        title: 'Create Sandbox', prompt: 'Name to show in Connect to Host', validateInput: validate,
        value: adapter.id + '-' + randomUUID().slice(0, 8)
    });
    if (!name || validate(name)) return;
    const plan = await adapter.load(context).prepare(signal, report);
    if (!plan) return;
    signal.throwIfAborted();
    const approved = await vscode.window.showWarningMessage('Create billable sandbox “' + name + '”?', {
        modal: true, detail: plan.detail + '\nSave the verified Agent Host key in VS Code Secret Storage. Disconnect leaves the sandbox running.'
    }, plan.approve);
    if (approved !== plan.approve) return;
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
    if (await vscode.window.showInformationMessage('Sandbox “' + name + '” is provisioned.', {
        modal: true, detail: 'Connect now or choose this sandbox later in Connect to Host.'
    }, action) === action) return host;
}

export async function sandboxes(context: vscode.ExtensionContext, others: Host[], controller: AbortController,
    createIssue?: string): Promise<SandboxHost | undefined> {
    const all = records(context);
    const items = [
        ...providers.map(adapter => ({ label: 'Create Sandbox...', description: adapter.name, adapter })),
        ...all.map(({id, entry}) => ({ label: entry.name, description: entry.host ? 'Provisioned' : 'Cleanup required',
            detail: entry.description, id, entry }))
    ];
    const choice = await vscode.window.showQuickPick(items, { title: 'Sandboxes', placeHolder: 'Create or manage a sandbox in this profile' });
    if (!choice) return;
    const { signal } = controller;
    let phase = 'checking the platform and sign-in';
    try {
        signal.throwIfAborted();
        if ('adapter' in choice) {
            if (createIssue) {
                void vscode.window.showErrorMessage(createIssue);
                return;
            }
            const taken = new Set([...others.map(host => host.target), ...all.map(({entry}) => entry.name)]);
            return await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification, title: 'Create Sandbox', cancellable: true
            }, async (progress, token) => {
                const subscription = token.onCancellationRequested(() => controller.abort());
                try {
                    return await create(context, choice.adapter, taken, signal, message => {
                        phase = message;
                        progress.report({ message });
                    });
                } finally { subscription.dispose(); }
            });
        }
        const { id, entry } = choice;
        const remove = 'Delete Sandbox...';
        const operation = await vscode.window.showQuickPick(entry.host ? ['Connect', remove] : [remove],
            { title: 'Manage ' + entry.name, placeHolder: entry.description });
        if (!operation) return;
        if (operation === 'Connect') return entry.host;
        const action = 'Delete Sandbox';
        const approved = await vscode.window.showWarningMessage('Delete sandbox “' + entry.name + '”?', {
            modal: true, detail: entry.description + '\nThis deletes the remote workspace and unsaved work, then removes the local key and assignment.'
        }, action);
        if (approved !== action) return;
        signal.throwIfAborted();
        phase = 'removing the sandbox';
        const adapter = providers.find(candidate => candidate.id === entry.provider);
        if (!adapter) throw Error();
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Deleting sandbox' }, async () => {
            // An ambiguous delete must not leave a connectable alias. Keep its
            // recovery data and Secret Storage reference until absence is verified.
            await context.globalState.update(id, { ...entry, host: undefined });
            await adapter.load(context).remove(entry.recovery, signal);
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
