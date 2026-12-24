import { homedir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse } from 'node:path';
import { isAlias, isNode, isPair, isScalar, parseDocument, visit } from 'yaml';
import { validateEnvironment, type Environment } from './environment.js';
import { document, localReader, projectRoot, relativePath, snapshot } from './files.js';
import { gitReader, type AzureReposToken, type GitSource } from './git.js';
import { resolveMachine } from './manifest.js';
import type { Profile } from './profile.js';
import { check, fields } from './validation.js';

export type Project = { file: string } | { directory: string } | GitSource;
type Reader = (name: string) => Promise<Buffer | undefined>;
type Entry = {
    version: number;
    source?: GitSource | { directory: string };
    sandbox?: { aca: unknown };
    devcontainer?: string;
    ai?: unknown;
};

export class ProjectError extends Error {}

function yaml(data?: Buffer) {
    check(data && data.length <= 256 * 1024);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, prettyErrors: false });
    check(!doc.errors.length && !doc.warnings.length && !doc.directives?.yaml.explicit);
    visit(doc, (_, node, path) => {
        check(path.length < 32 && !isAlias(node));
        if (isNode(node)) check(!node.anchor && !node.tag);
        if (isPair(node)) check(isScalar(node.key) && typeof node.key.value === 'string' &&
            !['<<','__proto__','prototype','constructor'].includes(node.key.value));
    });
    return doc.toJS({ maxAliasCount: 0 }) as unknown;
}

function entry(data: Buffer): Entry {
    const spec = yaml(data) as Entry;
    fields(spec, ['version','source','sandbox','devcontainer','ai']);
    check(spec.version === 1);
    if (spec.sandbox !== undefined) {
        fields(spec.sandbox, ['aca']);
        check(spec.sandbox.aca !== undefined);
    }
    return spec;
}

function aiSettings(data: unknown, env: Environment) {
    fields(data, ['harness','inference','model','displayName','maxInputTokens','maxOutputTokens','effortLevel']);
    const { harness, inference, model, displayName, maxInputTokens, maxOutputTokens, effortLevel } = data as {
        harness: string; inference: string; model: string; displayName?: string; maxInputTokens?: number;
        maxOutputTokens?: number; effortLevel?: 'low' | 'medium' | 'high';
    };
    check(harness === 'copilot-cli' && inference === 'foundry');
    env.model = { deployment: model, displayName, maxInputTokens, maxOutputTokens };
    if (effortLevel !== undefined) env.copilot = { effortLevel };
}

async function discover(read: Reader, explicit?: string) {
    if (explicit !== undefined) {
        const path = relativePath(explicit);
        check(['devcontainer.json','.devcontainer.json'].includes(basename(path)));
        const file = await read(path);
        check(file);
        return { path, data: document(file) };
    }
    let found;
    for (const path of ['.devcontainer/devcontainer.json', '.devcontainer.json']) {
        const file = await read(path);
        if (file) {
            check(!found);
            found = { path, data: document(file) };
        }
    }
    return found;
}

/** Only an explicit project selection starts discovery. Never consult an ambient editor folder. */
export async function loadProject(selection: Project, signal?: AbortSignal, azureRepos?: AzureReposToken): Promise<Profile> {
    let hint = 'Check remote-ahp.yaml, its version and relative paths.';
    try {
        signal?.throwIfAborted();
        const omit = new Set<string>();
        let read: Reader, sourceRead: Reader;
        let root: string | undefined;
        const environment: Environment = {};
        const gitHint = 'Use a public GitHub or Azure Repos HTTPS URL and an accessible ref. For Azure Repos, check the selected account’s repository read access and Azure DevOps consent.';
        if ('git' in selection) {
            hint = gitHint;
            const remote = await gitReader(selection, signal, azureRepos);
            environment.checkout = remote.checkout;
            read = sourceRead = remote.read;
        } else {
            fields(selection, ['file' in selection ? 'file' : 'directory']);
            const path = 'file' in selection ? selection.file : selection.directory;
            check(isAbsolute(path));
            root = await realpath('file' in selection ? dirname(path) : path);
            check(root !== parse(root).root);
            read = sourceRead = localReader(root);
        }
        const name = 'file' in selection ? relativePath(basename(selection.file)) : 'remote-ahp.yaml';
        const data = await read(name);
        hint = 'Check remote-ahp.yaml, its version and relative paths.';
        check(data || !('file' in selection));
        const spec: Entry = data ? entry(data) : { version: 1 };
        if (root) omit.add(join(root, name));
        const section = async (value: unknown) => {
            if (typeof value !== 'string') return value;
            const path = relativePath(value);
            check(/\.ya?ml$/i.test(path));
            if (root) omit.add(join(root, path));
            return yaml(await read(path));
        };
        hint = 'Check sandbox.aca against the supported ACA manifest fields, sizes and HTTPS read rules.';
        const manifest = await section(spec.sandbox?.aca);
        resolveMachine(manifest);
        if (spec.ai !== undefined) {
            hint = 'Check ai. This adapter supports copilot-cli, foundry and a model deployment name.';
            aiSettings(await section(spec.ai), environment);
            validateEnvironment(environment);
        }
        hint = 'Check source. Select one directory or Git repository. A selected folder or URL cannot redirect to another source.';
        const source = spec.source;
        if (source !== undefined) {
            check(source && typeof source === 'object');
            if ('git' in source) {
                check('file' in selection);
                hint = gitHint;
                const remote = await gitReader(source, signal, azureRepos);
                environment.checkout = remote.checkout;
                sourceRead = remote.read;
                root = undefined;
            } else {
                fields(source, ['directory']);
                if ('file' in selection) {
                    root = await projectRoot(root!, source.directory);
                    sourceRead = localReader(root);
                } else check(source.directory === '.' || source.directory === './');
            }
        }
        hint = 'Check the image-based dev container. Choose one definition or specify its relative path in devcontainer.';
        const dc = await discover(sourceRead, spec.devcontainer);
        if (dc) environment.devcontainer = dc.data;
        validateEnvironment(environment);
        hint = 'Check the folder for unsupported paths, links or large files. Exclude extra files with .remote-ahpignore.';
        if (root === homedir()) throw new ProjectError('Select a project folder inside your home directory.');
        const files = root ? await snapshot(root, sourceRead, omit, signal) : {};
        signal?.throwIfAborted();
        return { environment, files, manifest, sourceDirectory: root, devcontainerPath: dc?.path };
    } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ProjectError) throw error;
        throw new ProjectError('Invalid sandbox profile. ' + hint);
    }
}
