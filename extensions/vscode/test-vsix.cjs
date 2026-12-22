const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { verify } = require('./verify-release.cjs');
const { version } = require('./package.json');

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
        execFileSync(process.execPath, ['--test', 'test/commands.test.cjs', 'test/extension.test.cjs', 'test/insiders.test.cjs', 'test/sandboxes.test.cjs'],
            { cwd: __dirname, env, stdio: 'inherit' });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
testPackages().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
