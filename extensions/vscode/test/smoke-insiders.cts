// Optional desktop check. Run the installed VSIX against a loopback mock in a fresh profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname, isAbsolute, resolve } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const id = 'zetomatoz.remote-ahp-insiders';
let phase = 'checking the macOS app and package';

// VS Code loads this copy in its extension test runner, alongside the installed VSIX.
exports.run = async function () {
    const vscode = require('vscode');
    const dir = dirname(__dirname);
    const mark = (value: string) => fs.writeFileSync(join(dir, 'step'), value);
    mark('window');
    const extension = vscode.extensions.getExtension(id);
    assert.ok(vscode.workspace.isAgentManaged);
    mark('installation');
    assert.ok(extension && fs.realpathSync(extension.extensionPath).startsWith(fs.realpathSync(join(dir, 'extensions')) + '/'));
    await extension.activate();
    assert.equal(vscode.workspace.getConfiguration('remoteAhpInsiders').get('hosts', []).length, 1);
    const config = vscode.workspace.getConfiguration('chat');
    for (let round = 1; round <= 2; round++) {
        mark('connect');
        const connecting = vscode.commands.executeCommand('remoteAhpInsiders.connect');
        await wait(750);
        await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
        await connecting;
        mark('initialize');
        const initialized = join(dir, 'initialized-' + round);
        for (let i = 0; i < 60 && !fs.existsSync(initialized); i++) await wait(100);
        assert.ok(fs.existsSync(initialized));
        mark('configuration');
        assert.equal(config.get('remoteAgentHosts', []).length, 0);
        mark('disconnect');
        await vscode.commands.executeCommand('remoteAhpInsiders.disconnect');
        const closed = join(dir, 'closed-' + round);
        for (let i = 0; i < 60 && !fs.existsSync(closed); i++) await wait(100);
        assert.ok(fs.existsSync(closed));
    }
    fs.writeFileSync(join(dir, 'passed'), vscode.version);
};

async function smoke() {
    const { execFile } = require('node:child_process');
    const { promisify } = require('node:util');
    const { once } = require('node:events');
    const { WebSocketServer } = require('../../../packages/remote-ahp/node_modules/ws');
    const { verify } = require('../verify-release.cts');
    const { version } = require('../package.json');
    const app = process.env.REMOTE_AHP_INSIDERS_APP ?? '/Applications/Visual Studio Code - Insiders.app';
    if (process.platform !== 'darwin' || !isAbsolute(app)) throw Error();
    const cli = join(app, 'Contents/Resources/app/bin/code');
    const desktop = join(app, 'Contents/MacOS/Code - Insiders');
    const vsix = resolve(__dirname, '../../../dist/remote-ahp-insiders-' + version + '.vsix');
    await verify(vsix, 'insiders');
    // Keep the profile path short for the macOS desktop's Unix sockets.
    const dir = fs.mkdtempSync('/private/tmp/remote-ahp-insiders-');
    const mock = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    let count = 0;
    try {
        await once(mock, 'listening');
        mock.on('connection', (peer, request) => {
            const round = ++count;
            peer.on('error', () => {});
            if (request.url !== '/' || request.headers.authorization) return peer.terminate();
            peer.once('message', data => {
                const message = JSON.parse(data);
                if (message.method === 'initialize' && JSON.stringify(message.params).includes('vscode-agents-window')) {
                    fs.writeFileSync(join(dir, 'initialized-' + round), '');
                }
            });
            peer.once('close', () => fs.writeFileSync(join(dir, 'closed-' + round), ''));
        });
        const profile = join(dir, 'profile');
        const driver = join(dir, 'driver');
        const runner = join(driver, 'runner.cjs');
        const launch = (executable: string, ...args: string[]) => promisify(execFile)(executable, ['--user-data-dir', profile, '--extensions-dir',
            join(dir, 'extensions'), ...args], {
            timeout: 60000, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, VSCODE_IPC_HOOK_CLI: undefined }
        });
        fs.mkdirSync(driver);
        fs.writeFileSync(runner, require('node:module').stripTypeScriptTypes(fs.readFileSync(__filename, 'utf8')));
        fs.writeFileSync(join(driver, 'extension.js'), 'exports.activate = () => {};');
        fs.writeFileSync(join(driver, 'package.json'), JSON.stringify({
            name: 'remote-ahp-smoke', publisher: 'local', version: '1.0.0', main: './extension.js',
            engines: { vscode: '^1.151.0' }, capabilities: { agentsWindow: { supported: true } }
        }));
        phase = 'installing the VSIX';
        await launch(cli, '--install-extension', vsix, '--force');
        fs.mkdirSync(join(profile, 'User'), { recursive: true });
        fs.writeFileSync(join(profile, 'User/settings.json'), JSON.stringify({
            'remoteAhpInsiders.hosts': [{ target: 'ws://127.0.0.1:' + mock.address().port }],
            'chat.tools.terminal.enableAutoApprove': false, 'chat.tools.global.autoApprove': false,
            'chat.remoteAgentHostsEnabled': true, 'chat.remoteAgentHostsAutoConnect': true,
            'workbench.startupEditor': 'none', 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false
        }));
        phase = 'running the Agents window';
        // The macOS CLI may detach before the test runner completes. Wait on the desktop process.
        await launch(desktop, '--agents', '--enable-proposed-api=' + id, '--skip-welcome', '--skip-release-notes',
            '--extensionDevelopmentPath=' + driver, '--extensionTestsPath=' + runner);
        phase = 'checking the two connections';
        assert.equal(count, 2);
        console.log('Two Agents initializations and disconnects passed in VS Code', fs.readFileSync(join(dir, 'passed'), 'utf8'));
    } catch (error) {
        const step = join(dir, 'step');
        if (fs.existsSync(step)) {
            const value = fs.readFileSync(step, 'utf8');
            if (/^(window|installation|connect|initialize|configuration|disconnect)$/.test(value)) phase = value;
        }
        throw error;
    } finally {
        for (const peer of mock.clients) peer.terminate();
        await new Promise(resolve => mock.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

if (require.main === module) smoke().catch(() => {
    console.error('Insiders smoke test failed while ' + phase + '. Check REMOTE_AHP_INSIDERS_APP and proposed API compatibility.');
    process.exitCode = 1;
});
