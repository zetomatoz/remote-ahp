// VS Code Stable on macOS. The desktop installs the unmodified Marketplace VSIX.
// The extension tests runner answers only the test prompts. No Azure token enters the harness.
const fs = require('node:fs');
const { join, dirname, resolve } = require('node:path');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const net = require('node:net');
const id = 'zetomatoz.remote-ahp';
const check = (ok) => {
    if (!ok) throw Error('Pilot check failed');
};
const save = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const load = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

async function exchange(WebSocket, local, expected) {
    check(/^ws:\/\/127\.0\.0\.1:\d+$/.test(local.address) && /^[a-f0-9]{64}$/.test(local.connectionToken));
    const ws = new WebSocket(local.address + '/?tkn=' + local.connectionToken);
    ws.on('error', () => {});
    const signal = AbortSignal.timeout(60000);
    try {
        await once(ws, 'open', { signal });
        let seq = 0;
        async function rpc(method, params) {
            const id = ++seq;
            const result = new Promise<{protocolVersion?: string, encoding?: string, data?: string}>((resolve, reject) => {
                function done(frame) {
                    const reply = JSON.parse(frame.toString());
                    if (reply.id !== id || reply.method) return;
                    cleanup();
                    if (reply.error) reject(Error());
                    else resolve(reply.result);
                }
                function fail() {
                    cleanup();
                    reject(Error());
                }
                function cleanup() {
                    ws.off('message', done);
                    ws.off('close', fail);
                    signal.removeEventListener('abort', fail);
                }
                ws.on('message', done);
                ws.once('close', fail);
                signal.addEventListener('abort', fail, { once: true });
            });
            ws.send(JSON.stringify({ jsonrpc: '2.0', method, params, id }));
            return result;
        }
        const channel = 'ahp-root://';
        const hello = await rpc('initialize', { channel, clientId: randomUUID(), protocolVersions: ['1.2.0'] });
        check(hello.protocolVersion === '1.2.0');
        await rpc('ping', { channel });
        const file = await rpc('resourceRead', { uri: 'file:///workspace/Program.cs' });
        const source = file.encoding === 'base64' ? Buffer.from(file.data, 'base64').toString() : file.data;
        check(source === expected);
    } finally {
        ws.terminate();
    }
}

// VS Code loads this copy in the desktop test process.
exports.run = async function () {
    const vscode = require('vscode');
    const root = dirname(__dirname);
    const step = (name) => save(join(root, 'step'), name);
    const { version, round, offline, target, library, expected } = load(join(root, 'control'));
    const { WebSocket } = require(library);
    step('installation');
    const extension = vscode.extensions.getExtension(id);
    check(extension && !extension.isActive && extension.packageJSON.version === version);
    check(fs.realpathSync(extension.extensionPath).startsWith(fs.realpathSync(join(root, 'extensions')) + '/'));
    const run = (name) => vscode.commands.executeCommand('remoteAhp.' + name);
    let prompts = 0,
        saves = 0,
        approvals = 0,
        received = 0,
        connected = 0;
    let error = false;
    const ui = {
        async showWarningMessage(text, options, action) {
            check(
                !offline &&
                    round === 1 &&
                    text === 'Use Azure CLI for ACA in this profile?' &&
                    options.modal &&
                    action === 'Use Azure CLI' &&
                    ++approvals === 1
            );
            return action;
        },
        async showQuickPick(items, options) {
            if (options.placeHolder === 'Remember this credential for this destination?') {
                check(round === 1 && ++saves === 1 && items.includes('Save in VS Code Secret Storage'));
                return 'Save in VS Code Secret Storage';
            }
            const host = items.find((item) => item.label === target);
            check(host);
            return host;
        },
        async showInputBox(options) {
            step('credential prompt');
            check(++prompts === 1 && round === 1 && options.password);
            const socket = net.connect(join(root, 'handoff'));
            const chunks = [];
            for await (const chunk of socket) chunks.push(chunk);
            return Buffer.concat(chunks).toString();
        },
        showErrorMessage() {
            error = true;
            return Promise.resolve(undefined);
        },
        createOutputChannel(...args) {
            const channel = vscode.window.createOutputChannel(...args);
            return {
                info(line) {
                    if (line === 'Connected to Agent Host.') connected++;
                    if (line === 'Received an ACA access token from Azure CLI.') received++;
                    channel.info(line);
                },
                show: (...args) => channel.show(...args),
                dispose: () => channel.dispose()
            };
        }
    };
    // Scope the UI test double to the actual packaged module, only during activation.
    // Command dispatch, user settings, global state and SecretStorage use the desktop APIs.
    const Module = require('node:module');
    const original = Module._load;
    let hooked = false;
    try {
        Module._load = function (name, parent, ...rest) {
            const real = original.call(this, name, parent, ...rest);
            if (name !== 'vscode' || !parent?.filename.startsWith(extension.extensionPath + '/')) return real;
            hooked = true;
            Object.setPrototypeOf(ui, real.window);
            return Object.create(real, { window: { value: ui } });
        };
        step('activation');
        await extension.activate();
    } finally {
        Module._load = original;
    }
    check(hooked);
    if (!offline && round === 1) {
        step('select Azure CLI');
        await run('useAzureCli');
        check(!error && approvals === 1);
    }
    const tmp = join(root, 'temp' + round);
    process.env.TMPDIR = tmp;
    try {
        step('connect');
        await run('connect');
        check(!error && prompts === (round === 1 ? 1 : 0) && saves === prompts);
        step('profile');
        const dirs = fs.readdirSync(tmp).filter((file) => file.startsWith('remote-ahp-'));
        check(dirs.length === 1);
        const settings = join(tmp, dirs[0], 'User', 'settings.json');
        const local = load(settings)['chat.remoteAgentHosts'][0];
        step('Agents window upstream');
        for (let i = 0; i < 200 && !connected; i++) await wait(200);
        check(connected > 0 && (offline || received > 0));
        step('AHP initialize, ping and sample read');
        await exchange(WebSocket, local, expected);
        check(connected > 1 && (offline || received > 1));
        step('disconnect');
        await run('disconnect');
        check(!fs.existsSync(settings));
        if (round === 2) await run('forget');
        check(!error);
        save(join(root, 'done' + round), { version: vscode.version, prompts, saves, connected, received });
    } finally {
        await run('disconnect');
    }
};

// Terminate only the disposable Agents app launched with this exact user-data-dir.
async function closeAgents(tmp: string) {
    for (const name of fs.readdirSync(tmp).filter((file) => file.startsWith('remote-ahp-'))) {
        const path = join(tmp, name);
        const lock = join(path, 'code.lock');
        let pid;
        try {
            pid = Number(fs.readFileSync(lock, 'utf8'));
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
            else continue;
        }
        check(Number.isSafeInteger(pid) && pid > 1);
        const command = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
        check(command.includes('Visual Studio Code.app/Contents/MacOS/Code') && command.includes(path));
        process.kill(pid, 'SIGTERM');
        for (let i = 0; i < 80; i++) {
            try {
                process.kill(pid, 0);
            } catch {
                break;
            }
            await wait(100);
        }
    }
}

async function main() {
    const { version } = require('../../extensions/vscode/package.json');
    const app = '/Applications/Visual Studio Code.app/Contents';
    const bundle = resolve(__dirname, '../../dist/remote-ahp-' + version + '.vsix');
    const library = require.resolve('../../packages/remote-ahp/node_modules/ws');
    const { verify } = require('../../extensions/vscode/verify-release.cts');
    await verify(bundle, 'marketplace');
    const expected = fs.readFileSync(join(__dirname, '../dotnet/Program.cs'), 'utf8');
    const offline = process.argv[2] === '--offline';
    check(process.argv.length === (offline ? 3 : 2) && process.platform === 'darwin');
    const root = fs.mkdtempSync('/private/tmp/ahp-check-');
    const hostProfile = join(root, 'host');
    const driver = join(root, 'driver');
    const runner = join(driver, 'runner.cjs');
    const launch = (exe, ...args) =>
        promisify(execFile)(
            exe,
            ['--user-data-dir', hostProfile, '--extensions-dir', join(root, 'extensions'), ...args],
            {
                timeout: 160000,
                env: { ...process.env, VSCODE_IPC_HOOK_CLI: undefined, ELECTRON_RUN_AS_NODE: undefined }
            }
        );
    let mock, handoff, key, host;
    let phase = 'assignment';
    try {
        if (offline) {
            key = randomBytes(32).toString('hex');
            const testKey = key;
            const { WebSocketServer } = require(library);
            mock = new WebSocketServer({ host: '127.0.0.1', port: 0 });
            await once(mock, 'listening');
            mock.on('connection', (ws, request) => {
                if (request.url !== '/?tkn=' + testKey) return ws.terminate();
                ws.on('error', () => {});
                ws.on('message', (bytes) => {
                    const { method, id } = JSON.parse(bytes.toString());
                    if (!id) return;
                    const result =
                        method === 'initialize'
                            ? { protocolVersion: '1.2.0' }
                            : method === 'resourceRead'
                              ? { data: expected }
                              : {};
                    ws.send(JSON.stringify({ jsonrpc: '2.0', result, id }));
                });
            });
            host = { target: 'ws://127.0.0.1:' + mock.address().port, auth: 'token' };
        } else {
            const input = JSON.parse(fs.readFileSync(0, 'utf8'));
            const a = input.assignment;
            check(
                /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(a.sandbox_id) &&
                    a.network === 'public' &&
                    a.host === a.sandbox_id + '--8080.eastus2.adcproxy.io'
            );
            check(/^[a-f0-9]{64}$/.test(input.key));
            key = input.key;
            input.key = undefined;
            const sessionsFile = join(root, 'sessions.json');
            save(sessionsFile, { pilot: { sandbox_id: a.sandbox_id, network: a.network, host: a.host } });
            host = { target: 'pilot', sessionsFile };
        }
        phase = 'desktop setup';
        fs.mkdirSync(driver);
        fs.writeFileSync(runner, require('node:module').stripTypeScriptTypes(fs.readFileSync(__filename, 'utf8')));
        // --extensionTestsPath makes VS Code use in-memory application storage. Use an ordinary
        // local driver extension instead, so the second process must read persisted state.
        fs.writeFileSync(
            join(driver, 'extension.js'),
            `
            exports.activate = () => {
                const vscode = require('vscode');
                setImmediate(() => require('./runner.cjs').run().catch(() => {}).finally(() =>
                    vscode.commands.executeCommand('workbench.action.quit')));
            };
        `
        );
        save(join(driver, 'package.json'), {
            name: 'ahp-pilot-check',
            publisher: 'local',
            version: '1.0.0',
            activationEvents: ['onStartupFinished'],
            main: './extension.js',
            engines: { vscode: '^1.151.0' }
        });
        await launch(join(app, 'Resources/app/bin/code'), '--install-extension', bundle, '--force');
        fs.mkdirSync(join(hostProfile, 'User'), { recursive: true });
        save(join(hostProfile, 'User/settings.json'), {
            'remoteAhp.hosts': [host],
            'workbench.startupEditor': 'none',
            'telemetry.telemetryLevel': 'off',
            'update.mode': 'none',
            'extensions.autoUpdate': false
        });
        handoff = net.createServer((socket) => {
            socket.end(key);
            key = undefined;
            handoff.close();
        });
        handoff.listen(join(root, 'handoff'));
        await once(handoff, 'listening');
        for (const round of [1, 2]) {
            phase = 'desktop launch';
            const tmp = join(root, 'temp' + round);
            fs.mkdirSync(tmp);
            save(join(root, 'control'), { version, round, offline, library, expected, target: host.target });
            try {
                await launch(
                    join(app, 'MacOS/Code'),
                    '--skip-welcome',
                    '--skip-release-notes',
                    '--extensionDevelopmentPath=' + driver
                );
                check(!key && !handoff.listening);
                const result = load(join(root, 'done' + round));
                console.log(
                    'PASS',
                    offline ? 'local fixture' : 'Azure CLI',
                    'VS Code',
                    result.version,
                    'VSIX',
                    version,
                    'launch',
                    round,
                    'host key prompts',
                    result.prompts,
                    'saves',
                    result.saves,
                    'Agents upstream plus AHP initialize, ping, Program.cs; Azure CLI token events',
                    result.received
                );
            } finally {
                await closeAgents(tmp);
            }
        }
    } catch {
        const path = join(root, 'step');
        if (fs.existsSync(path)) phase = load(path);
        console.error('VS Code pilot failed during', phase);
        process.exitCode = 1;
    } finally {
        handoff?.close();
        if (mock) {
            for (const peer of mock.clients) peer.terminate();
            mock.close();
        }
        fs.rmSync(root, { recursive: true, force: true });
    }
}
if (require.main === module)
    main().catch(() => {
        console.error('Pilot setup or cleanup failed');
        process.exitCode = 1;
    });
