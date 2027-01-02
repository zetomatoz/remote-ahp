const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { readZip, readVSIXPackage } = require('@vscode/vsce/out/zip');
const { packageEditions } = require('./package.cts');
const { verify } = require('./verify-release.cts');
const { version } = require('./package.json');

async function testPrivatePackages(dir: string) {
    const input = join(dir, 'synthetic.json');
    const settings = { host: 'gateway.example.org', tenant: randomUUID(), clientId: randomUUID(), apiId: randomUUID() };
    function build(value: object) {
        writeFileSync(input, JSON.stringify(value));
        packageEditions(dir, input);
    }
    for (const extra of [{host:'https://example.org'}, {key:'forbidden'}, {apiId:settings.clientId}])
        assert.throws(() => build({ ...settings, ...extra }), /Invalid private OpenShell configuration/);
    build(settings);
    for (const name of ['remote-ahp', 'remote-ahp-insiders']) {
        const path = join(dir, 'openshell', name + '-' + version + '.vsix');
        const { manifest } = await readVSIXPackage(path);
        assert.deepEqual(manifest.remoteAhpEnterprise, settings);
        const insiders = name === 'remote-ahp-insiders';
        assert.deepEqual(manifest.enabledApiProposals, insiders ? ['remoteAgentHost'] : undefined);
        await assert.rejects(verify(path, insiders ? 'insiders' : 'marketplace'));
    }
}

async function testPackages() {
    const dir = mkdtempSync(join(tmpdir(), 'remote-ahp-test-'));
    try {
        const env = { ...process.env };
        delete env.REMOTE_AHP_SOURCE;
        for (const [edition, name, variable] of [
            ['marketplace', 'remote-ahp', 'REMOTE_AHP_EXTENSION'],
            ['insiders', 'remote-ahp-insiders', 'REMOTE_AHP_INSIDERS_EXTENSION']
        ]) {
            const path = resolve(__dirname, '../../dist', `${name}-${version}.vsix`);
            const { manifest, files } = await verify(path, edition);
            const docs: Map<string, Buffer> = await readZip(path, (file: string) => /^extension\/(readme|changelog)\.md$/i.test(file));
            const markdown = new Map([...docs].map(([file, bytes]) => [file.toLowerCase(), bytes.toString('utf8')]));
            assert.equal(markdown.get('extension/changelog.md')?.match(/^## (.+)$/m)?.[1], version);
            const readme = markdown.get('extension/readme.md');
            assert.ok(readme?.includes('/extensions/vscode/docs/setup.md'));
            if (edition === 'insiders') assert.match(readme, /--enable-proposed-api=zetomatoz.remote-ahp-insiders/);
            else assert.doesNotMatch(readme, /insiders/i);
            await assert.rejects(verify(path, edition === 'insiders' ? 'marketplace' : 'insiders'));
            const root = join(dir, name);
            mkdirSync(join(root, 'out'), { recursive: true });
            writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
            for (const [file, bytes] of files) {
                const dest = join(root, file.slice('extension/'.length));
                mkdirSync(dirname(dest), { recursive: true });
                writeFileSync(dest, bytes);
            }
            env[variable] = root;
        }
        await testPrivatePackages(dir);
        execFileSync(process.execPath, ['--test', 'test/commands.test.cts', 'test/extension.test.cts', 'test/insiders.test.cts',
            'test/sandboxes.test.cts', 'test/managed.test.cts'],
            { cwd: __dirname, env, stdio: 'inherit' });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
testPackages().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
