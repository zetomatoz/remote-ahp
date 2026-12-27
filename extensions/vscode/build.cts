const { buildSync } = require('esbuild');
const { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { basename, join, resolve } = require('node:path');

const options: import("esbuild").BuildOptions = {
    // Bundle from TypeScript so the Insiders build can drop the profile writer.
    alias: { '@remote-ahp/core': resolve('../../packages/remote-ahp/src/index.ts') },
    bundle: true, platform: 'node', mainFields: ['module', 'main'], target: 'node22', metafile: true,
    define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' }
};
const clients = buildSync({
    ...options, external: ['vscode', './registry.js', './sandboxes/aca.js', './sandboxes/managed.js'], outdir: 'out',
    entryPoints: ['src/extension.ts', 'src/insiders.ts', 'src/bridge.ts', 'src/authentication.ts', 'src/registry.ts']
});

// Keep Azure management code outside the two activation bundles. The library
// resolves ../assets/ from its module URL, including in a relocated VSIX.
const provider = buildSync({
    ...options, external: ['vscode'], entryPoints: ['src/sandboxes/aca.ts', 'src/sandboxes/managed.ts'], outdir: 'out/sandboxes',
    banner: { js: "const providerUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { ...options.define, 'import.meta.url': 'providerUrl' }
});
mkdirSync('out/assets', { recursive: true });
for (const script of ['ingress.js', 'checkout.js']) {
    copyFileSync(join('../../packages/aca-provisioning/dist', script), join('out/sandboxes', script));
}
for (const file of require('./package.json').files.filter((file: string) => file.startsWith('out/assets/'))) {
    copyFileSync(join('../../packages/aca-provisioning/assets', basename(file)), file);
}

const licenses = new Map();
for (const file of Object.keys({ ...clients.metafile.inputs, ...provider.metafile.inputs })) {
    const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(file);
    if (!match) continue;
    const [, dir, name] = match;
    const version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
    const license = readdirSync(dir).find((f: string) => /^licen[cs]e(?:-MIT)?(\.(md|txt))?$/i.test(f));
    if (!license) throw Error('Missing license for ' + name);
    const id = name + '@' + version;
    if (!licenses.has(id)) licenses.set(id, id + '\n' + readFileSync(join(dir, license), 'utf8'));
}
writeFileSync('out/THIRD-PARTY-NOTICES.txt', [...licenses.values()].join('\n'));
