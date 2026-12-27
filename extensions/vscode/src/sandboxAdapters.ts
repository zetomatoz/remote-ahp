import vscode = require('vscode');
import { hasGatewaySettings, read } from './azureSandboxSettings';
import type { SandboxAdapter, SandboxDefaults, SandboxHost } from './sandboxes';
import type { ManagedRecovery } from '@remote-ahp/aca-provisioning/managed';

export interface ManagedSandboxAdapter extends SandboxAdapter {
    link?(signal: AbortSignal): Promise<void>;
    linkInference?(signal: AbortSignal): Promise<void>;
    checkInference?(host: SandboxHost, recovery: unknown, signal: AbortSignal): Promise<void>;
    access?(name: string, recovery: unknown, canGrant: boolean, signal: AbortSignal): Promise<void>;
}

interface Registration {
    id: string;
    aliases?: readonly string[];
}

interface CreateOption extends vscode.QuickPickItem {
    defaults: SandboxDefaults;
    select?: (defaults: SandboxDefaults) => Promise<SandboxDefaults | undefined>;
}

export interface DirectRegistration extends Registration {
    mode: 'direct';
    choices(config: vscode.WorkspaceConfiguration): { primary: CreateOption[]; sources: CreateOption[] };
    load(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): SandboxAdapter;
}

export interface ManagedRegistration extends Registration {
    mode: 'managed';
    createDescription: string;
    label: string;
    inference?: {
        name: string;
        linkDescription: string;
        requiresTurnCheck?(recovery: unknown): boolean;
    };
    git?: {
        linkDescription?: string;
        /** UI hint only. The platform authorizes grants against the verified profile. */
        supports(recovery: unknown): boolean;
    };
    hasSettings(config: vscode.WorkspaceConfiguration): boolean;
    load(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): ManagedSandboxAdapter;
}

export type SandboxRegistration = DirectRegistration | ManagedRegistration;

async function selectGit(defaults: SandboxDefaults) {
    const url = await vscode.window.showInputBox({ title: 'Create from Git',
        prompt: 'Azure Repos or public GitHub HTTPS URL without credentials. Use remote-ahp.yaml for a ref or subdirectory.',
        placeHolder: 'https://dev.azure.com/org/project/_git/repo', ignoreFocusOut: true });
    if (!url?.trim()) return;
    return { ...defaults, workspaceProfile: undefined, workspaceGit: url.trim() };
}

async function selectPath(defaults: SandboxDefaults, folder: boolean) {
    const files = await vscode.window.showOpenDialog({
        title: folder ? 'Select the project folder to upload' : 'Select a trusted Remote AHP or Dev Container file',
        canSelectMany: false, canSelectFolders: folder, canSelectFiles: !folder,
        filters: folder ? undefined : { 'Workspace profiles': ['yaml','yml','json','jsonc'] }
    });
    if (!files?.length || files[0].scheme !== 'file') return;
    return folder ? { ...defaults, workspaceProfile: undefined, workspaceDirectory: files[0].fsPath } :
        { ...defaults, workspaceProfile: files[0].fsPath };
}

function acaChoices(config: vscode.WorkspaceConfiguration) {
    const defaults: Record<string, string> = {};
    for (const key of ['groupResourceId', 'foundryAccount', 'managedIdentity', 'vnetConnection', 'workspaceProfile']) {
        const value = read(config, 'aca', key);
        if (typeof value === 'string') defaults[key] = value;
    }
    const name = 'Azure Container Apps';
    const primary: CreateOption[] = [{ label: 'Create Sandbox...', description: name, defaults }];
    if (Object.keys(defaults).length) {
        primary[0].description += ' · Use defaults';
        primary.push({ label: 'Create with Other Settings...', description: name, defaults: {} });
    }
    const sources: CreateOption[] = [
        { defaults, label: 'Create from File...', description: 'remote-ahp.yaml, devcontainer.json or sandbox.json',
            select: values => selectPath(values, false) },
        { defaults, label: 'Create from Folder...', description: 'Review and upload a local project snapshot',
            select: values => selectPath(values, true) },
        { defaults, label: 'Create from Git...', description: 'Check out Azure Repos or public GitHub in the sandbox', select: selectGit }
    ];
    return { primary, sources };
}

// Only code bundled in the VSIX may register an adapter. The picker uses this
// metadata without loading a cloud SDK or either adapter's credentials code.
export const builtins: readonly SandboxRegistration[] = [
    {
        id: 'managed', aliases: ['enterprise'], mode: 'managed', label: 'Azure Container Apps',
        createDescription: 'Use the approved image and repository',
        git: {linkDescription: 'Link your developer account in Credential Manager', supports: () => true},
        inference: {
            name: 'Foundry', linkDescription: 'For platforms using your personal inference permissions',
            requiresTurnCheck(recovery) {
                const model = (recovery as {owner?: ManagedRecovery})?.owner?.profile?.foundry;
                return !!model && 'authentication' in model && model.authentication === 'delegated';
            }
        },
        hasSettings: hasGatewaySettings,
        load(context, config) {
            const module: typeof import('./sandboxes/managed') = require('./sandboxes/managed.js');
            return module.managed(context, config);
        }
    },
    {
        id: 'aca', mode: 'direct', choices: acaChoices,
        load(context) {
            const module: typeof import('./sandboxes/aca') = require('./sandboxes/aca.js');
            return module.aca(context);
        }
    }
];
