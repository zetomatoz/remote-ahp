import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { parse, visit } from 'jsonc-parser';
import { fields, validateEnvironment, type DevContainer, type Environment } from './environment.js';
import { check } from './validation.js';

export interface Profile {
    environment: Environment;
    files: Record<string, Uint8Array>;
}

const limit = 1024 * 1024;
const sensitive = /^(?:\.git|\.ssh|\.azure|\.aws|\.env(?:\..*)?|\.netrc|\.npmrc|\.git-credentials|id_rsa|id_ed25519|.+\.(?:key|pfx|pem|p12))$/i;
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

async function read(path: string, root: string) {
    check(isAbsolute(path) && (await realpath(path)) === normalize(path) && path.startsWith(root + sep));
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await handle.stat();
        check(stat.isFile() && stat.size <= limit);
        const buffer = Buffer.alloc(stat.size);
        const read = await handle.read(buffer);
        check(read.bytesRead === stat.size);
        return buffer;
    } finally { await handle.close(); }
}

function document(data: Buffer) {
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

/** Explicit, local user-selected files only. No workspace discovery or variable interpolation. */
export async function loadProfile(path: string): Promise<Profile> {
    try {
        check(isAbsolute(path));
        const root = await realpath(dirname(path));
        const input = document(await read(join(root, basename(path)), root));
        const files: Record<string, Uint8Array> = {};
        const relative = (name: string) => {
            check(typeof name === 'string' && filePath(name));
            return read(join(root, name), root);
        };
        let environment: Environment;
        if (['devcontainer.json','.devcontainer.json'].includes(basename(path))) {
            environment = { devcontainer: input };
        } else {
            fields(input, ['$schema','version','diskImage','devcontainer','files','copilot','model','git','nuget']);
            // The optional schema is an editor hint. Never open a schema URL at provisioning time.
            const {$schema, version, devcontainer, files: paths = [], ...other} = input;
            check($schema === undefined || typeof $schema === 'string');
            check(version === 1 && Array.isArray(paths) && paths.length <= 100);
            environment = other;
            if (devcontainer !== undefined) {
                check(typeof devcontainer === 'string' && ['devcontainer.json','.devcontainer.json'].includes(basename(devcontainer)));
                environment.devcontainer = document(await relative(devcontainer)) as DevContainer;
            }
            let size = 0;
            for (const name of paths) {
                check(typeof name === 'string' && !Object.hasOwn(files, name));
                const bytes = await relative(name);
                size += bytes.length;
                check(size <= limit * 4);
                files[name] = bytes;
            }
        }
        validateFiles(files);
        validateEnvironment(environment);
        return { environment, files };
    } catch {
        throw Error('Invalid sandbox profile. Check local files, allowed image, user, settings and supported devcontainer.json properties.');
    }
}
