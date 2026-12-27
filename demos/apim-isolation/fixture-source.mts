import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// The disposable images run plain JavaScript, independently of the operator's Node version.
export function fixtureSource(filename: 'client.mjs' | 'git-server.mjs' | 'hook-server.mjs'): string {
    const source = readFileSync(new URL(filename.replace(/\.mjs$/, '.mts'), import.meta.url), 'utf8');
    return stripTypeScriptTypes(source);
}
