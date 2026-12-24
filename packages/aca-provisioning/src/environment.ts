import { validateCheckout, type Checkout } from './git.js';
import { check, guid, fields } from './validation.js';


export interface DevContainer {
    name?: string;
    image: string;
    remoteUser?: string;
    workspaceFolder?: string;
    containerEnv?: Record<string, string>;
    postCreateCommand?: string | string[];
    // Editor metadata has no effect in a headless Agent Host.
    customizations?: object;
    portsAttributes?: object;
    $schema?: string;
}
export type DiskImage = { name: string } | { id: string };
export interface GitAuthor { name: string; email: string }
export interface Model {
    deployment: string;
    displayName?: string;
    maxInputTokens?: number;
    maxOutputTokens?: number;
}
export type Repository = {
    organization: string;
    repository: string;
    access: 'read' | 'push';
} & ({ provider: 'azureRepos'; project: string; identityResourceId: string } |
    { provider: 'github'; secretId: string; secretKey: string });
export interface Feed {
    organization: string;
    project: string;
    feed: string;
    identityResourceId: string;
    // Azure Artifacts may return GUID-based service URLs in its index.
    projectId?: string;
    feedId?: string;
    /** Exact delivery hosts for pre-signed package downloads. No identity is attached. */
    downloadHosts?: string[];
}
export interface Environment {
    diskImage?: DiskImage;
    checkout?: Checkout;
    devcontainer?: DevContainer;
    copilot?: { includeCoAuthoredBy?: boolean; disableAllHooks?: boolean; effortLevel?: 'low' | 'medium' | 'high' };
    model?: Model;
    git?: { author?: 'developer' | 'agent'; agent?: GitAuthor; remote?: Repository };
    nuget?: { public?: boolean; azureArtifacts?: Feed };
}

export const baseImage = 'mcr.microsoft.com/devcontainers/base@sha256:dca96aa414e65c927502c2c6164674d8ea1dfda8ee2c47f83b6315416869b1be';
export const defaultDisk = { name: 'azure-dev' };
const agent = { name: 'Remote AHP Agent', email: 'remote-ahp-agent@users.invalid' };

const scalar = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value);
const segment = (value: string) => scalar(value, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/) && !value.endsWith('.');
export const validIdentity = (id: string) => scalar(id,
    /^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[a-z0-9_.-]+\/providers\/Microsoft\.ManagedIdentity\/userAssignedIdentities\/[a-z0-9_-]+$/i) &&
    guid.test(id.split('/')[2]);
export const validAcr = (image: string) => scalar(image,
    /^[a-z0-9]{5,50}(?:-[a-z0-9]{1,12})?\.azurecr\.io\/(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*@sha256:[a-f0-9]{64}$/);

export function validateAuthor(author: GitAuthor) {
    fields(author, ['name', 'email']);
    check(scalar(author.name, /^[^\u0000-\u001f\u007f<>]{1,96}$/) && author.name.trim() &&
        scalar(author.email, /^[\w.+-]{1,80}@[\w.-]{1,128}$/));
}

export function validateEnvironment(env: Environment) {
    fields(env, ['checkout','diskImage','devcontainer','model','copilot','git','nuget']);
    if (env.checkout !== undefined) {
        check(!env.git?.remote);
        validateCheckout(env.checkout);
    }
    if (env.diskImage !== undefined) {
        const image = env.diskImage;
        fields(image, ['name','id']);
        check(Object.keys(image).length === 1 && ('id' in image ? scalar(image.id, guid) :
            scalar(image.name, /^[a-z0-9][a-z0-9.-]{0,62}$/)));
    }
    const dc = env.devcontainer;
    if (dc !== undefined) {
        fields(dc, ['name','image','remoteUser','workspaceFolder','containerEnv','postCreateCommand','customizations','portsAttributes','$schema']);
        check(scalar(dc.image, /^mcr\.microsoft\.com\/devcontainers\/[a-z0-9][a-z0-9.-]{0,79}(?::[\w][\w.-]{0,127}|@sha256:[a-f0-9]{64})$/));
        if (dc.remoteUser !== undefined) check(['acadev','vscode'].includes(dc.remoteUser));
        if (dc.workspaceFolder !== undefined) check(scalar(dc.workspaceFolder, /^\/(?:workspace|workspaces\/[a-z0-9][\w.-]{0,62})$/i));
        if (dc.containerEnv !== undefined) {
            fields(dc.containerEnv, ['DOTNET_NOLOGO','DOTNET_CLI_TELEMETRY_OPTOUT','DOTNET_SKIP_FIRST_TIME_EXPERIENCE','LANG','TZ','NODE_ENV']);
            for (const value of Object.values(dc.containerEnv)) check(scalar(value, /^[a-zA-Z0-9_/.:+-]{1,80}$/));
        }
        const command = dc.postCreateCommand;
        if (command !== undefined) {
            const args = Array.isArray(command) ? command : [command];
            check(args.length > 0 && args.length <= 64 && args.every(arg => scalar(arg, /^[^\u0000-\u001f\u007f]{1,512}$/)) &&
                JSON.stringify(args).length <= 1024);
        }
    }
    if (env.copilot !== undefined) {
        const cli = env.copilot;
        fields(cli, ['includeCoAuthoredBy','disableAllHooks','effortLevel']);
        for (const value of [cli.disableAllHooks, cli.includeCoAuthoredBy]) check(value === undefined || typeof value === 'boolean');
        check(cli.effortLevel === undefined || ['low','medium','high'].includes(cli.effortLevel));
    }
    if (env.model !== undefined) {
        const model = env.model;
        fields(model, ['deployment','displayName','maxInputTokens','maxOutputTokens']);
        check(scalar(model.deployment, /^[\w][\w.-]{0,63}$/));
        if (model.displayName !== undefined) check(scalar(model.displayName, /^[\w .()-]{1,80}$/));
        for (const limit of [model.maxInputTokens, model.maxOutputTokens]) {
            check(limit === undefined || Number.isSafeInteger(limit) && limit >= 1 && limit <= 2_000_000);
        }
    }
    if (env.git !== undefined) {
        fields(env.git, ['author','agent','remote']);
        check(env.git.author === undefined || ['developer','agent'].includes(env.git.author));
        if (env.git.agent !== undefined) validateAuthor(env.git.agent);
        const repo = env.git.remote;
        if (repo !== undefined) {
            fields(repo, ['provider','organization','repository','access', ...(repo?.provider === 'azureRepos' ?
                ['project','identityResourceId'] : ['secretId','secretKey'])]);
            check(segment(repo.organization) && segment(repo.repository) && ['read','push'].includes(repo.access));
            if (repo.provider === 'azureRepos') check(segment(repo.project) && validIdentity(repo.identityResourceId));
            else check(repo.provider === 'github' && segment(repo.secretId) && scalar(repo.secretKey, /^[\w.-]{1,96}$/));
        }
    }
    if (env.nuget !== undefined) {
        fields(env.nuget, ['public','azureArtifacts']);
        check(env.nuget.public === undefined || typeof env.nuget.public === 'boolean');
        const feed = env.nuget.azureArtifacts;
        if (feed !== undefined) {
            fields(feed, ['organization','project','feed','identityResourceId','projectId','feedId','downloadHosts']);
            check(segment(feed.organization) && segment(feed.project) && segment(feed.feed) && validIdentity(feed.identityResourceId));
            if (feed.projectId !== undefined || feed.feedId !== undefined) check(scalar(feed.projectId, guid) && scalar(feed.feedId, guid));
            if (feed.downloadHosts !== undefined) {
                const hosts = feed.downloadHosts;
                check(Array.isArray(hosts) && hosts.length <= 8 && new Set(hosts).size === hosts.length &&
                    hosts.every(host => scalar(host, /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.(?:blob\.core\.windows\.net|vsblob\.(?:vsassets\.io|visualstudio\.com))$/)));
            }
        }
    }
}

export function workloadIdentities(env: Environment) {
    const repo = env.git?.remote;
    return [repo?.provider === 'azureRepos' ? repo.identityResourceId : undefined, env.nuget?.azureArtifacts?.identityResourceId]
        .filter((v): v is string => !!v);
}

export function repositoryUrl(repo: Repository) {
    return repo.provider === 'azureRepos' ?
        'https://dev.azure.com/' + repo.organization + '/' + repo.project + '/_git/' + repo.repository :
        'https://github.com/' + repo.organization + '/' + repo.repository + '.git';
}

export function feedPath(feed: Feed, ids = false) {
    return '/' + feed.organization + '/' + (ids ? feed.projectId : feed.project) + '/_packaging/' +
        (ids ? feed.feedId : feed.feed) + '/nuget/v3/';
}

// Materialize only the non-credential values the developer container needs.
export function runtimeConfig(env: Environment, caller?: GitAuthor) {
    validateEnvironment(env);
    const author = env.git?.author === 'developer' ? caller : env.git?.agent ?? agent;
    check(author);
    validateAuthor(author);
    const dc = env.devcontainer;
    const feeds = [];
    if (env.nuget?.public) feeds.push('https://api.nuget.org/v3/index.json');
    if (env.nuget?.azureArtifacts) feeds.push('https://pkgs.dev.azure.com' + feedPath(env.nuget.azureArtifacts) + 'index.json');
    const folder = dc?.workspaceFolder ?? '/workspace';
    const projectFolder = env.checkout?.subdirectory ? folder + '/' + env.checkout.subdirectory : folder;
    return {
        image: dc?.image ?? baseImage, user: dc?.remoteUser ?? 'acadev', folder, projectFolder, checkout: env.checkout,
        containerEnv: dc?.containerEnv ?? {}, postCreateCommand: dc?.postCreateCommand, author, feeds,
        repository: env.git?.remote && repositoryUrl(env.git.remote),
        copilot: { includeCoAuthoredBy: true, disableAllHooks: true, ...env.copilot }
    };
}
