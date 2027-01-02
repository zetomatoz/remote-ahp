const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const stable = require('./package.json');

function insidersManifest() {
    const manifest = structuredClone(stable);
    manifest.name = 'remote-ahp-insiders';
    manifest.displayName = 'Remote - AHP Insiders';
    manifest.description = 'Experimental in-memory host registration for the VS Code Insiders Agents window.';
    manifest.enabledApiProposals = ['remoteAgentHost'];
    manifest.capabilities.agentsWindow = { supported: true };
    const { commands, configuration } = manifest.contributes;
    const rename = (key: string) => key.replace(/^remoteAhp\./, 'remoteAhpInsiders.');
    manifest.activationEvents = manifest.activationEvents.map((event: string) => event.replace(/^onCommand:remoteAhp\./, 'onCommand:remoteAhpInsiders.'));
    for (const command of commands) {
        command.command = rename(command.command);
        command.category = 'Remote-AHP Insiders';
    }
    configuration.title = manifest.displayName;
    configuration.properties = Object.fromEntries(
        Object.entries(configuration.properties).map(([key, value]) => [rename(key), value]));
    return manifest;
}

// Only stage the selected entry point. Never modify the source Marketplace manifest.
function pack(dist: string, manifest: {name: string, version: string, files: string[], scripts: unknown, devDependencies: unknown}, overrides: Record<string, string>) {
    const sources: Record<string, string> = { 'CHANGELOG.md': 'docs/changelog.md', ...overrides };
    const docs = overrides['README.md'] ? 'docs/' : '';
    const stage = mkdtempSync(join(tmpdir(), 'remote-ahp-vsix-'));
    try {
        const { scripts, devDependencies, ...runtime } = manifest;
        writeFileSync(join(stage, 'package.json'), JSON.stringify(runtime, null, 2));
        for (const file of runtime.files) {
            mkdirSync(dirname(join(stage, file)), { recursive: true });
            copyFileSync(join(__dirname, sources[file] ?? file), join(stage, file));
        }
        execFileSync(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package',
            '--no-dependencies',
            '--baseContentUrl', 'https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/' + docs,
            '--baseImagesUrl', 'https://raw.githubusercontent.com/zetomatoz/remote-ahp/main/extensions/vscode/' + docs,
            '--out', join(dist, `${manifest.name}-${manifest.version}.vsix`)], { cwd: stage, stdio: 'inherit' });
    } finally {
        rmSync(stage, { recursive: true, force: true });
    }
}

function packageEditions(root: string, input?: string) {
    const dist = input ? join(root, 'openshell') : root;
    const settings: {remoteAhpEnterprise?: unknown} = {};
    if (input) {
        try {
            const { gateway } = require('./src/openShell.ts');
            settings.remoteAhpEnterprise = gateway(JSON.parse(readFileSync(input, 'utf8')));
        } catch {
            throw Error('Invalid private OpenShell configuration. Supply host, tenant, clientId and apiId only.');
        }
    }
    mkdirSync(dist, { recursive: true });
    pack(dist, { ...stable, ...settings }, {});
    pack(dist, { ...insidersManifest(), ...settings }, { 'out/extension.js': 'out/insiders.js', 'README.md': 'docs/insiders.md' });
}

module.exports = { packageEditions };
if (require.main === module) {
    if (process.argv.length > 3) throw Error('Expected at most one OpenShell settings file.');
    packageEditions(resolve(__dirname, '../../dist'), process.argv[2]);
}
