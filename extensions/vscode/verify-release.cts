const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { readVSIXPackage, readZip } = require('@vscode/vsce/out/zip');
const { version } = require('./package.json');

async function verify(path: string, edition: string) {
    assert.ok(['marketplace', 'insiders'].includes(edition));
    const insiders = edition === 'insiders';
    const { manifest, xmlManifest } = await readVSIXPackage(path);
    const identity = xmlManifest.PackageManifest.Metadata[0].Identity[0].$;
    assert.equal(manifest.publisher, 'zetomatoz');
    assert.equal(manifest.name, insiders ? 'remote-ahp-insiders' : 'remote-ahp');
    assert.equal(manifest.version, version);
    assert.equal(manifest.main, './out/extension.js');
    assert.equal(manifest.enableProposedApi, undefined);
    assert.deepEqual(manifest.enabledApiProposals, insiders ? ['remoteAgentHost'] : undefined);
    assert.equal(manifest.capabilities.agentsWindow?.supported, insiders ? true : undefined);
    const prefix = insiders ? 'remoteAhpInsiders.' : 'remoteAhp.';
    const { configuration } = manifest.contributes;
    const commands: { command: string, title: string }[] = manifest.contributes.commands;
    assert.ok(commands.every(item => item.command.startsWith(prefix)));
    assert.ok(commands.some(item => item.command === prefix + 'sandboxes'));
    assert.ok(commands.some(item => item.command === prefix + 'managedGit' && item.title === 'Managed Git Access...'));
    assert.ok(!commands.some(item => item.command === prefix + 'enterpriseGit'));
    assert.deepEqual(manifest.activationEvents, ['onCommand:' + prefix + 'enterpriseGit']);
    assert.ok(commands.some(item => item.command === prefix + 'useAzureCli'));
    assert.ok(Object.keys(configuration.properties).every(key => key.startsWith(prefix)));
    const mode = configuration.properties[prefix + 'sandboxes.mode'];
    assert.equal(mode.scope, 'machine');
    assert.equal(manifest.remoteAhpEnterprise, undefined);
    assert.ok(commands.some(item => item.command === prefix + 'connectOpenShell'));
    assert.equal(mode.default, 'openshell');
    const gateway = configuration.properties[prefix + 'openShell'];
    assert.equal(gateway.scope, 'machine');
    assert.equal(gateway.additionalProperties, false);
    assert.deepEqual(Object.keys(gateway.properties), ['host', 'tenant', 'clientId', 'apiId']);
    assert.deepEqual(mode.enum, ['openshell', 'managed', 'direct', 'enterprise']);
    const allowDirect = configuration.properties[prefix + 'sandboxes.allowDirect'];
    assert.equal(allowDirect.scope, 'machine');
    assert.equal(allowDirect.type, 'boolean');
    assert.equal(allowDirect.default, true);
    for (const key of ['aca.groupResourceId', 'aca.foundryAccount', 'aca.managedIdentity', 'aca.vnetConnection', 'aca.workspaceProfile',
        'managed.endpoint', 'managed.applicationId', 'managed.tenantId',
        'enterprise.endpoint', 'enterprise.applicationId', 'enterprise.tenantId']) {
        const setting = configuration.properties[prefix + 'sandboxes.' + key];
        assert.equal(setting.scope, 'machine');
        assert.equal(setting.type, 'string');
        assert.equal(setting.default, '');
        if (key.startsWith('enterprise.')) assert.match(setting.deprecationMessage, /sandboxes\.managed/);
    }
    assert.match(configuration.properties[prefix + 'sandboxes.aca.workspaceProfile'].description, /remote-ahp\.yaml/);
    assert.equal(identity.Publisher, manifest.publisher);
    assert.equal(identity.Id, manifest.name);
    assert.equal(identity.Version, version);
    assert.equal(identity.TargetPlatform, undefined);
    const files = await readZip(path, (name: string) => /\.(?:[cm]?js|node)$/.test(name) || name.startsWith('extension/out/assets/'));
    const assets = ['bootstrap-hosts.txt', 'configure.sh', 'resolve.sh', 'setup.sh', 'stage-host.sh', 'start.sh'];
    assert.deepEqual([...files.keys()].sort(), ['extension/out/extension.js', 'extension/out/registry.js', 'extension/out/sandboxes/aca.js', 'extension/out/sandboxes/managed.js',
        'extension/out/sandboxes/ingress.js', 'extension/out/sandboxes/checkout.js', ...assets.map(name => 'extension/out/assets/' + name)].sort());
    for (const script of ['ingress.js', 'checkout.js']) {
        assert.ok(files.get('extension/out/sandboxes/' + script).equals(
            readFileSync(join(__dirname, '../../packages/aca-provisioning/dist', script))));
    }
    for (const asset of assets) {
        assert.ok(files.get('extension/out/assets/' + asset).equals(
            readFileSync(join(__dirname, '../../packages/aca-provisioning/assets', asset))));
    }
    const bundle = files.get('extension/out/extension.js').toString('utf8');
    const provider = files.get('extension/out/sandboxes/aca.js').toString('utf8');
    const managed = files.get('extension/out/sandboxes/managed.js').toString('utf8');
    const registry = files.get('extension/out/registry.js').toString('utf8');
    assert.ok(bundle.includes('./registry.js'));
    assert.ok(!/SandboxGroupClient|X-Consent-Code|DefaultAzureCredential|empty-workspace-fixture/.test(registry + bundle));
    assert.ok(registry.includes('./sandboxes/managed.js') && !bundle.includes('X-Consent-Code'));
    assert.ok(managed.includes('/Sandbox.Use') && managed.includes('X-Consent-Code'));
    assert.ok(managed.includes('X-Expected-Foundry-Identity') && managed.includes('foundryModel') && managed.includes('billable'));
    assert.ok(managed.includes('/foundry') && managed.includes('delegated/') && managed.includes('Connect Managed Foundry'));
    assert.ok(!/client_secret|refresh_token|https:\/\/(?:cognitiveservices|ai)\.azure\.com\//.test(managed));
    assert.ok(!/SandboxGroupClient|DefaultAzureCredential|registerRemoteAgentHost|createProfile|application\/x-git-upload-pack-request/.test(managed));
    assert.ok(registry.includes('./sandboxes/aca.js') && !bundle.includes('SandboxGroupClient'));
    for (const marker of ['ACA Sandbox Manifest', 'raw.githubusercontent.com', 'application/x-git-upload-pack-request', '.remote-ahpignore']) {
        assert.ok(provider.includes(marker) && !bundle.includes(marker));
    }
    assert.ok(provider.includes('SandboxGroupClient') && provider.includes('https://management.azuredevcompute.io/.default'));
    assert.ok(!/AzureCliCredential|DefaultAzureCredential|registerRemoteAgentHost|createProfile|settings\.json|anonymous-get\.m[jt]s/.test(provider));
    assert.equal(bundle.includes('registerRemoteAgentHost'), insiders);
    assert.equal(bundle.includes('createProfile'), !insiders);
    if (insiders) assert.ok(!/settings\.json|--user-data-dir|writeFileSync|chat\.remoteAgentHosts/.test(bundle));
    else assert.ok(!/remoteAhpInsiders|enable-proposed-api/.test(bundle));
    return { manifest, files };
}

async function release(dir: string, edition = 'marketplace') {
    const name = edition === 'insiders' ? 'remote-ahp-insiders' : 'remote-ahp';
    const file = `${name}-${version}.vsix`;
    assert.deepEqual(readdirSync(dir), [file]);
    await verify(join(dir, file), edition);
    console.log('Verified', file);
}

module.exports = { verify };
if (require.main === module) {
    release(process.argv[2], process.argv[3]).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
