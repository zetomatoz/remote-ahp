import { builtins, type SandboxRegistration } from './sandboxAdapters';

// Reserve every built-in ID and historical alias before adding other trusted providers.
export function createRegistry(additional: readonly SandboxRegistration[] = []) {
    const providers = Object.freeze([...builtins, ...additional]);
    const names = new Map<string, SandboxRegistration>();
    for (const provider of providers) {
        for (const name of [provider.id, ...(provider.aliases ?? [])]) {
            if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || names.has(name)) throw Error('Invalid or duplicate sandbox provider ID.');
            names.set(name, provider);
        }
    }
    return Object.freeze({ providers, find: (id: string) => names.get(id) });
}

export const registry = createRegistry();
