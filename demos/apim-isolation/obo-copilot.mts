// Optional operator-only check after the expiry evidence has been collected.
// Node 24: obo-copilot.mts alpha stage <pinned archive directory>, then alpha prompt.
// Staging never runs a model. A prompt consumes one new chat turn, with no retry or tool approval.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from '../../extensions/vscode/node_modules/esbuild/lib/main.js';
import { connect, responsePolicy, running, type Pilot } from './obo-aca.mts';
import { verifyHookPolicy } from './hook-aca.mts';

type SendPrompt = typeof import('../dotnet/prompt.mts').sendPrompt;
type Client = Parameters<SendPrompt>[0];
type Register = typeof import('../../packages/remote-ahp/src/registration.ts').register;
const root = fileURLToPath(new URL('../../', import.meta.url));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// Bundled locally with the real registration and demo prompt. No operator code or state is bundled.
// The ephemeral token passes only through an anonymous pipe and the in-guest loopback connection.
async function guest(register: Register, sendPrompt: SendPrompt, Socket: new (url: string) => Client) {
    const { randomBytes, randomUUID } = await import('node:crypto');
    const { spawn } = await import('node:child_process');
    const { EventEmitter } = await import('node:events');
    const { setTimeout: pause } = await import('node:timers/promises');
    const [commit, account, deployment] = process.argv.slice(2);
    const key = randomBytes(32).toString('hex');
    const signal = AbortSignal.timeout(170_000);
    const service = spawn('/bin/bash', ['-ec',
        'cat | "$HOME/.vscode/code-$1" agent host --new-instance --foreground --host 127.0.0.1 --port 18080 ' +
        '--connection-token-file /dev/stdin --user-data-dir "$HOME/.ahp-profile" --idle-timeout 240', 'host', commit],
        { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    service.stdin.on('error', () => {});
    service.stdin.end(key);
    let stage = 21;
    async function open() {
        for (let i = 0; i < 60 && service.exitCode === null && !signal.aborted; i++) {
            const socket = new Socket('ws://127.0.0.1:18080/?tkn=' + key);
            socket.on('error', () => {});
            try {
                await EventEmitter.once(socket, 'open', { signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
                return socket;
            } catch { socket.terminate(); }
            await pause(500);
        }
        throw Error();
    }
    let contributor: Client | undefined;
    let client: Client | undefined;
    try {
        contributor = await open();
        stage = 22;
        await register(contributor, account, signal, { deployment });
        stage = 23;
        const chat = await open();
        client = chat;
        let next = 0;
        function request(method: string, params: object) {
            const id = ++next;
            return new Promise<any>((resolve, reject) => {
                function cleanup() {
                    chat.off('message', onMessage);
                    chat.off('close', fail);
                    signal.removeEventListener('abort', fail);
                }
                function fail() { cleanup(); reject(Error()); }
                function onMessage(bytes: Buffer) {
                    try {
                        const reply = JSON.parse(bytes.toString());
                        if (reply.method || reply.id !== id) return;
                        if (reply.error) return fail();
                        cleanup();
                        resolve(reply.result);
                    } catch { fail(); }
                }
                if (signal.aborted || chat.readyState !== chat.OPEN) return fail();
                signal.addEventListener('abort', fail, { once: true });
                chat.once('close', fail);
                chat.on('message', onMessage);
                chat.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
            });
        }
        const hello = await request('initialize', {
            channel: 'ahp-root://', clientId: randomUUID(), protocolVersions: ['1.2.0']
        });
        if (hello.protocolVersion !== '1.2.0') throw Error();
        stage = 24;
        await sendPrompt(chat, request, signal, deployment);
        stage = 0;
    } catch { /* Report only a fixed phase. */ }
    finally {
        client?.terminate();
        contributor?.terminate();
        if (service.pid) {
            try { process.kill(-service.pid, 'SIGTERM'); } catch {}
            await pause(1500);
            try { process.kill(-service.pid, 'SIGKILL'); } catch {}
        }
    }
    process.exit(stage);
}

export async function assets() {
    const dir = join(root, 'packages/aca-provisioning');
    const pins = await readFile(join(dir, 'assets/stage-host.sh'), 'utf8');
    const commit = pins.match(/^commit=([a-f0-9]{40})$/m)?.[1];
    const cli = pins.match(/^fetch cli-linux-x64 ([a-f0-9]{64})$/m)?.[1];
    const server = pins.match(/^fetch server-linux-x64 ([a-f0-9]{64})$/m)?.[1];
    assert(commit && cli && server);
    const result = await build({
        stdin: { resolveDir: root, contents: [
            "import { register } from './packages/remote-ahp/src/registration.ts';",
            "import { sendPrompt } from './demos/dotnet/prompt.mts';",
            "import WebSocket from './packages/remote-ahp/node_modules/ws/index.js';",
            '(' + guest.toString() + ')(register, sendPrompt, WebSocket).catch(() => process.exit(25));'
        ].join('\n') },
        platform: 'node', target: 'node22', format: 'cjs', bundle: true, write: false, logLevel: 'silent'
    });
    return {
        commit, cli, server,
        files: {
            stage: await readFile(join(root, 'infra/enterprise/image/stage.sh')),
            'ingress.mjs': await readFile(join(dir, 'dist/ingress.js')),
            'probe.cjs': result.outputFiles[0].contents
        }
    };
}

type Bundle = Awaited<ReturnType<typeof assets>>;
type Archive = 'cli' | 'server';

export async function archives(dir: string, bundle: Bundle) {
    async function load(name: Archive) {
        const file = join(dir, name + '-linux-x64.tgz');
        const info = await stat(file);
        assert(info.isFile() && info.size > 0 && info.size <= 512 * 1024 * 1024);
        const bytes = await readFile(file);
        assert(sha(bytes) === bundle[name]);
        return bytes;
    }
    return { cli: await load('cli'), server: await load('server') };
}

function checks(bundle: Bundle) {
    return Object.entries(bundle.files).map(([name, bytes]) => sha(bytes) + '  ' + name).join('\n');
}

export function stageCommand(bundle: Bundle) {
    return [
        'set -eu', 'cd /opt/ahp', 'test ! -e extracting', 'test ! -e staged',
        'cat cli-*.part > cli.tgz', 'cat server-*.part > server.tgz',
        "sha256sum --check --status <<'SUMS'", checks(bundle), bundle.cli + '  cli.tgz', bundle.server + '  server.tgz', 'SUMS',
        'mkdir extracting', 'chmod 644 cli.tgz server.tgz probe.cjs',
        'rm -f cli-*.part server-*.part',
        'bash stage offline ' + bundle.commit + ' >/dev/null 2>&1',
        'printf %s ' + bundle.commit + ' > staged'
    ].join('\n');
}

export function launchCommand(bundle: Bundle, account: string) {
    assert(/^[a-z][a-z0-9]{2,40}$/.test(account));
    // Marker creation is exclusive. Never retry after a timeout, lost reply or failed turn.
    const start = [
        'timeout -k 5s 185s setpriv --reuid=acadev --regid=acadev --clear-groups --no-new-privs',
        'env -i HOME=/home/acadev USER=acadev LOGNAME=acadev SHELL=/bin/bash LANG=C.UTF-8',
        'PATH=/opt/ahp:/usr/local/share/dotnet:/usr/local/bin:/usr/bin:/bin DOTNET_ROOT=/usr/local/share/dotnet',
        'DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/adc-proxy-ca.crt',
        'GIT_TERMINAL_PROMPT=0 GIT_SSL_CAINFO=/usr/local/share/ca-certificates/adc-proxy-ca.crt',
        '/opt/ahp/node /opt/ahp/probe.cjs ' + bundle.commit + ' ' + account + ' gpt-5-nano',
    ].join(' ');
    return [
        'set -eu', 'umask 077', 'ulimit -c 0', 'cd /opt/ahp',
        'test "$(cat staged)" = ' + bundle.commit,
        "sha256sum --check --status <<'SUMS'", checks(bundle), 'SUMS',
        'test -z "$(ls -A /workspace)"', 'mkdir /run/obo-copilot', 'cd /workspace',
        "nohup bash -c '", 'set +e', start, 'echo $? > /run/obo-copilot/result',
        "' </dev/null >/dev/null 2>&1 &"
    ].join('\n');
}

async function run(label: string, task: string, dir?: string) {
    assert((label === 'alpha' || label === 'beta') &&
        (task === 'stage' ? dir : (task === 'prompt' || task === 'status') && !dir));
    const { run, sub, alpha, beta, tenant, account } = process.env;
    assert(run && /^[0-9a-f]{12}$/.test(run) && alpha && beta && alpha !== beta && tenant && sub && account);
    const journal = join(root, 'tests/results/obo-' + run);
    const json = async (name: string) => JSON.parse(await readFile(join(journal, name + '.json'), 'utf8'));
    const state = await json('directory');
    assert(state.tag === run && state.sub === sub && state.tenant === tenant);
    assert.deepEqual(state.users, [alpha, beta]);
    const { id, end } = await json('guest-' + label);
    const p: Pilot = {
        run, sub, tenant, rg: 'rg-ahp-pilot-' + run, group: 'ahpsg' + run,
        owner: label === 'alpha' ? alpha : beta, miId: (await json('mi')).id, account, deployment: 'gpt-5-nano'
    };
    const policy = responsePolicy(p, {
        endpoint: 'https://ahpgw' + run + '.azure-api.net/obo/' + label + '-own',
        resource: 'api://' + state.apps.hook.appId
    });
    const api = await connect(p);
    let resolvedDisk: string | undefined;
    async function verify() {
        const vm = await running(api, p, id);
        verifyHookPolicy(vm.egressPolicy, policy);
        const disk = vm.sourcesRef?.diskImage;
        // The lab creates only azure-dev. ACA can return its resolved disk GUID
        // with no name and isPublic=false. Check the same journaled guest and
        // require a stable disk reference throughout staging and inference.
        assert(disk && (disk.name === 'azure-dev' || (!disk.name && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(disk.id ?? ''))));
        const reference = disk.id ?? disk.name;
        resolvedDisk ??= reference;
        assert(resolvedDisk && resolvedDisk === reference);
    }
    async function exec(command: string) {
        const r = await api.exec(id, { command }, { abortSignal: AbortSignal.timeout(90000) });
        assert(r.exitCode === 0);
        return r.stdout.trim();
    }
    await verify();
    if (task === 'stage') {
        phase = 'local archive or runtime validation';
        const bundle = await assets();
        const files = await archives(dir!, bundle);
        phase = 'preparing isolated staging directory';
        await exec([
            'set -eu', 'test ! -e /run/obo-copilot', 'test ! -e /home/acadev/.vscode',
            'test ! -e /home/acadev/.copilot', 'test -r /usr/local/share/ca-certificates/adc-proxy-ca.crt',
            'if mkdir -m755 /opt/ahp; then printf %s ' + id + ' >/opt/ahp/upload; fi',
            'cd /opt/ahp', 'test "$(cat upload)" = ' + id, 'test ! -e extracting'
        ].join('\n'));
        // Keep uploads small. Every byte is verified again in the sandbox before extraction.
        const parts: [string, Uint8Array][] = Object.entries(bundle.files);
        const chunk = 2 * 1024 * 1024;
        for (const [name, bytes] of Object.entries(files)) {
            for (let i = 0; i < bytes.length; i += chunk) {
                parts.push([name + '-' + String(i / chunk).padStart(4, '0') + '.part', bytes.subarray(i, i + chunk)]);
            }
        }
        phase = 'uploading pinned runtime';
        for (let i = 0; i < parts.length; i += 4) {
            await Promise.all(parts.slice(i, i + 4).map(async ([name, bytes]) => {
                const result = await api.writeFile(id, '/opt/ahp/' + name, bytes, {
                    mode: 0o600, abortSignal: AbortSignal.timeout(90000)
                });
                assert(result.success && (result.bytesWritten === undefined || result.bytesWritten === bytes.length));
            }));
        }
        phase = 'offline image staging';
        await exec(stageCommand(bundle));
        await verify();
        return { staged: true, commit: bundle.commit };
    }
    if (task === 'prompt') {
        phase = 'single-use launch';
        assert(end > Date.now() + 200000);
        await exec(launchCommand(await assets(), account));
    }
    phase = 'waiting for one Copilot CLI turn';
    for (let i = 0; i < 100; i++) {
        const result = await exec('test -d /run/obo-copilot || exit 1; test ! -s /run/obo-copilot/result || cat /run/obo-copilot/result');
        if (result === '0') {
            await verify();
            return { matched: true, tools: 0, provider: 'copilotcli', deployment: p.deployment };
        }
        if (result) {
            phase = ({21:'loopback startup', 22:'model registration', 23:'AHP initialization', 24:'no-tools reply check',
                124:'guest timeout'} as Record<string,string>)[result] ?? 'guest runtime';
            throw Error();
        }
        await delay(2000);
    }
    throw Error();
}

let phase = 'journal, owner or route verification';
if (import.meta.main) {
    try {
        const [label, task, dir, ...extras] = process.argv.slice(2);
        assert(extras.length === 0);
        console.log(JSON.stringify(await run(label, task, dir)));
    } catch {
        console.error('OBO Copilot check failed during ' + phase + '. Do not replay a started prompt.');
        process.exitCode = 1;
    }
}
