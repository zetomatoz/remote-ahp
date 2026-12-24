import { filePath, relativePath } from './files.js';
import { check, fields } from './validation.js';

export interface GitSource {
    git: string;
    ref?: string;
    subdirectory?: string;
}

export interface Checkout extends GitSource {
    commit: string;
}

/** Implemented only by the signing host. Never serialize this callback or its result. */
export type AzureReposToken = (repository: string, signal: AbortSignal) => Promise<string>;

export function azureRepository(url: string) {
    check(typeof url === 'string' && url.length <= 1024);
    // Validate the raw path before URL parsing can normalize dot segments, ports or backslashes.
    const match = /^https:\/\/(?:([a-z0-9-]+)@)?dev\.azure\.com\/([a-z0-9][a-z0-9-]{0,49})\/([^/]+)\/_git\/([^/]+)\/?$/i.exec(url);
    if (!match) return;
    const [, user, org, team, repo] = match;
    check(!user || user.toLowerCase() === org.toLowerCase());
    const segment = (value: string) => {
        const name = decodeURIComponent(value);
        check(/^[a-z0-9_][a-z0-9_.() -]{0,127}$/i.test(name) && !/[. ]$/.test(name));
        return encodeURIComponent(name);
    };
    const project = 'https://dev.azure.com/' + org + '/' + segment(team);
    const name = segment(repo);
    return { git: project + '/_git/' + name, api: project + '/_apis/git/repositories/' + name };
}

function repository(url: string) {
    check(typeof url === 'string');
    const path = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99})\/?$/i.exec(url)?.[1];
    check(path && !path.endsWith('.'));
    return path.replace(/\.git$/, '');
}

function checkSource(source: GitSource) {
    const { ref, subdirectory } = source;
    if (ref !== undefined) check(typeof ref === 'string' && ref.length <= 180 &&
        ref.split('/').every(part => /^[a-z0-9_][\w.-]*$/i.test(part) && !part.endsWith('.') && !part.endsWith('.lock')) &&
        !ref.includes('..'));
    if (subdirectory !== undefined) check(typeof subdirectory === 'string' && filePath(subdirectory));
}

export function validateCheckout(source: Checkout) {
    fields(source, ['git','ref','commit','subdirectory']);
    checkSource(source);
    check((azureRepository(source.git)?.git ?? 'https://github.com/' + repository(source.git) + '.git') === source.git &&
        typeof source.commit === 'string' && /^[a-f0-9]{40}$/.test(source.commit));
}

// This helper is private. Only canonical Azure Repos URLs receive a bearer.
async function metadata(url: string, signal: AbortSignal, sha = false, headers?: Record<string, string>) {
    const reply = await fetch(url, { redirect: 'error', credentials: 'omit', signal,
        headers: headers ?? (sha ? { Accept: 'application/vnd.github.sha' } : {}) });
    if (!sha && reply.status === 404) {
        await reply.body?.cancel();
        return;
    }
    if (reply.status !== 200 || !reply.body || reply.redirected || reply.headers.get('content-type')?.toLowerCase().startsWith('text/html')) {
        await reply.body?.cancel();
        throw Error();
    }
    const reader = reply.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return Buffer.concat(chunks);
            check((total += value.length) <= (sha ? 128 : 256 * 1024));
            chunks.push(value);
        }
    } finally { await reader.cancel(); }
}

function version(ref?: string): Record<string, string> {
    if (!ref) return {};
    const commit = /^[0-9a-f]{40}$/i.test(ref);
    const type = commit ? 'commit' : ref.startsWith('refs/tags/') ? 'tag' : 'branch';
    const name = ref.replace(/^refs\/(heads|tags)\//, '');
    check(name && !name.startsWith('refs/'));
    return { 'searchCriteria.itemVersion.version': name, 'searchCriteria.itemVersion.versionType': type };
}

export async function gitReader(source: GitSource, signal?: AbortSignal, authorize?: AzureReposToken) {
    fields(source, ['git','ref','subdirectory']);
    const azure = azureRepository(source.git);
    const dir = source.subdirectory;
    check(dir === undefined || typeof dir === 'string');
    const subdirectory = dir === undefined || dir === '.' || dir === './' ? undefined : relativePath(dir.replace(/\/$/, ''));
    const { ref } = source;
    checkSource({ ...source, subdirectory });
    const versionQuery = azure ? version(ref) : undefined;
    // Allow for interactive approval before starting the metadata timeout.
    const token = azure && await authorize?.(azure.git, signal ?? new AbortController().signal);
    const timeout = AbortSignal.timeout(30_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    if (azure) {
        check(token && !/\s/.test(token));
        const auth = { Authorization: 'Bearer ' + token };
        const query = new URLSearchParams({ 'api-version': '7.1', 'searchCriteria.$top': '1', ...versionQuery });
        const data = await metadata(azure.api + '/commits?' + query, deadline, false, { ...auth, Accept: 'application/json' });
        check(data);
        const { value } = JSON.parse(data.toString('utf8'));
        check(Array.isArray(value) && value.length === 1);
        const commit = value[0].commitId;
        const checkout = { git: azure.git, commit, ref, subdirectory };
        validateCheckout(checkout);
        if (ref && /^[0-9a-f]{40}$/i.test(ref)) check(commit === ref.toLowerCase());
        return { checkout, read(name: string) {
            const params = new URLSearchParams({ 'api-version': '7.1', 'versionDescriptor.versionType': 'commit',
                'versionDescriptor.version': commit, path: '/' + (subdirectory ? subdirectory + '/' : '') + relativePath(name) });
            return metadata(azure.api + '/items?' + params, deadline, false, { ...auth, Accept: 'application/octet-stream' });
        } };
    }
    const path = repository(source.git);
    const result = await metadata('https://api.github.com/repos/' + path + '/commits/' + encodeURIComponent(ref ?? 'HEAD'), deadline, true);
    const commit = result!.toString('utf8').trim();
    const checkout = { git: 'https://github.com/' + path + '.git', commit, ref, subdirectory };
    validateCheckout(checkout);
    if (ref && /^[0-9a-f]{40}$/i.test(ref)) check(ref.toLowerCase() === commit);
    const base = 'https://raw.githubusercontent.com/' + path + '/' + commit + '/' + (subdirectory ? subdirectory + '/' : '');
    return { checkout, read: (name: string) => metadata(base + relativePath(name), deadline) };
}
