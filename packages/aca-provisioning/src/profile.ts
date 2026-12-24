import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { limit, read, filePath, document, validateFiles } from './files.js';
import type { AzureReposToken } from './git.js';
import { loadProject } from './project.js';
import { validateEnvironment, type DevContainer, type Environment } from './environment.js';
import { check, fields } from './validation.js';
export { validateFiles };

export interface Profile {
    environment: Environment;
    manifest?: unknown;
    sourceDirectory?: string;
    devcontainerPath?: string;
    files: Record<string, Uint8Array>;
}

/** Only explicitly selected local entry files can initiate project discovery. */
export async function loadProfile(path: string, signal?: AbortSignal, azureRepos?: AzureReposToken): Promise<Profile> {
    if (/\.ya?ml$/i.test(path)) return loadProject({ file: path }, signal, azureRepos);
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
