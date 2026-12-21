const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { readVSIXPackage } = require('@vscode/vsce/out/zip');
const { version } = require('./package.json');

const platforms = {
    'osx-arm64': 'darwin-arm64',
    'win-x64': 'win32-x64',
    'linux-x64': 'linux-x64',
    'linux-arm64': 'linux-arm64'
};

async function verify(dir) {
    const artifacts = Object.keys(platforms).map(rid => 'remote-ahp-vscode-' + rid);
    assert.deepEqual(readdirSync(dir).sort(), artifacts.sort(), 'Unexpected set of VSIX artifacts');
    for (const [rid, target] of Object.entries(platforms)) {
        const folder = join(dir, 'remote-ahp-vscode-' + rid);
        const file = `remote-ahp-${version}-${target}.vsix`;
        assert.deepEqual(readdirSync(folder), [file], `Expected only ${file} in ${folder}`);
        const { manifest, xmlManifest } = await readVSIXPackage(join(folder, file));
        const identity = xmlManifest.PackageManifest.Metadata[0].Identity[0].$;
        assert.equal(manifest.publisher, 'zetomatoz');
        assert.equal(manifest.name, 'remote-ahp');
        assert.equal(manifest.version, version);
        assert.equal(identity.Publisher, manifest.publisher);
        assert.equal(identity.Id, manifest.name);
        assert.equal(identity.Version, version);
        assert.equal(identity.TargetPlatform, target);
        console.log('Verified', file);
    }
}

verify(process.argv[2]).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
