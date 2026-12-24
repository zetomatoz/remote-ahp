import { constants } from 'node:fs';
import { open, realpath, readdir, lstat } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { parse, visit } from 'jsonc-parser';
import ignore from 'ignore';
import { check } from './validation.js';

export const limit = 1024 * 1024;
const sensitive = /^(?:\.git|\.ssh|\.azure|\.aws|\.docker|\.kube|\.gnupg|\.config|\.env(?:\..*)?|\.netrc|\.pypirc|\.npmrc|\.gitconfig|\.git-credentials|credentials(?:\.json)?|secrets?\.json|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:key|pfx|pem|p12))$/i;
export function filePath(name: string) {
    const parts = name.split('/');
    return parts.length <= 8 && parts.every(part => /^(?:\.?[a-z0-9])[\w.-]{0,126}$/i.test(part) &&
        !part.endsWith('.') && !sensitive.test(part));
}

export function validateFiles(files: Record<string, Uint8Array>) {
    const names = Object.keys(files);
    const entries = new Set<string>();
    let size = 0;
    check(names.length <= 100);
    for (const name of names) {
        check(filePath(name) && files[name] instanceof Uint8Array && files[name].length <= limit);
        const key = name.toLowerCase();
        for (const entry of entries) check(entry !== key && !entry.startsWith(key + '/') && !key.startsWith(entry + '/'));
        entries.add(key);
        size += files[name].length;
    }
    check(size <= limit * 4);
}

export async function read(path: string, root: string) {
    check(isAbsolute(path) && (await realpath(path)) === normalize(path) && path.startsWith(root + sep));
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await handle.stat();
        check(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
        const buffer = Buffer.alloc(stat.size);
        const read = await handle.read(buffer);
        check(read.bytesRead === stat.size);
        return buffer;
    } finally { await handle.close(); }
}

export function document(data: Buffer) {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(data);
    const seen: Set<string>[] = [];
    visit(source, {
        onObjectBegin() { check(seen.length < 16); seen.push(new Set()); },
        onObjectProperty(key) {
            const keys = seen.at(-1)!;
            check(!keys.has(key) && !['__proto__','prototype','constructor'].includes(key));
            keys.add(key);
        },
        onObjectEnd() { seen.pop(); },
        onError() { throw Error(); }
    }, { allowTrailingComma: true });
    return parse(source, [], { allowTrailingComma: true });
}

export function relativePath(name: string) {
    check(typeof name === 'string');
    const relative = name.replace(/^\.\//, '');
    check(filePath(relative));
    return relative;
}

// Resolve one component at a time. A missing optional file is distinct from a
// broken link or an unreadable configuration, both of which must stop setup.
export function localReader(root: string) {
    const cache = new Map<string, Buffer | undefined>();
    let total = 0;
    return async (name: string) => {
        check(filePath(name));
        if (!cache.has(name)) {
            let path = root;
            try {
                for (const part of name.split('/')) {
                    path = join(path, part);
                    check(!(await lstat(path)).isSymbolicLink());
                }
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                cache.set(name, undefined);
                return;
            }
            const data = await read(path, root);
            // Bound ignored metadata as well as the eventual upload.
            check((total += data.length) <= 8 * limit);
            cache.set(name, data);
        }
        return cache.get(name);
    };
}

export async function projectRoot(root: string, relative: string) {
    if (relative === '.' || relative === './') return root;
    check(typeof relative === 'string');
    const path = join(root, relativePath(relative.replace(/\/$/, '')));
    check(await realpath(path) === path && (await lstat(path)).isDirectory());
    return path;
}

const excluded = /^(?:node_modules|\.vscode|\.idea|\.DS_Store|\.remote-ahpignore|remote-ahp(?:\.[\w.-]+)?\.ya?ml)$/i;

export async function snapshot(root: string, readFile: ReturnType<typeof localReader>, omit: Set<string>, signal?: AbortSignal) {
    const files: Record<string, Uint8Array> = {};
    const decode = new TextDecoder('utf-8', { fatal: true });
    const custom = ignore().add(decode.decode(await readFile('.remote-ahpignore')));
    let size = 0, visited = 0;
    type Filter = (path: string) => boolean;
    async function walk(prefix: string, parents: Filter[]) {
        signal?.throwIfAborted();
        const dir = join(root, prefix.slice(0, -1));
        check(await realpath(dir) === dir);
        const rules = ignore().add(decode.decode(await readFile(prefix + '.gitignore')));
        const filters = [...parents, (name: string) => rules.ignores(name.slice(prefix.length))];
        const entries = await readdir(dir, { withFileTypes: true });
        visited += entries.length;
        check(visited <= 10000);
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            signal?.throwIfAborted();
            const name = prefix + entry.name;
            if (excluded.test(entry.name) || sensitive.test(entry.name) || omit.has(join(root, name))) continue;
            const path = name + (entry.isDirectory() ? '/' : '');
            if (custom.ignores(path) || filters.some(skip => skip(path))) continue;
            check(filePath(name));
            if (entry.isDirectory()) await walk(path, filters);
            else {
                check(entry.isFile() && Object.keys(files).length < 100);
                const bytes = await readFile(name);
                check(bytes && (size += bytes.length) <= 4 * limit);
                files[name] = bytes;
            }
        }
    }
    await walk('', []);
    validateFiles(files);
    return files;
}
