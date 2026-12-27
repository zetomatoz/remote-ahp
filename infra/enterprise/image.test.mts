import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { build, target } from './image/build.mts';

const subscription = '12345678-0000-0000-0000-000000000000';
const base = '/subscriptions/' + subscription + '/resourceGroups/rg';
const identity = base + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/webhook';
const model = identity.replace('/webhook', '/foundry-1');
const builder = '12345678-0000-0000-0000-000000000001';
const image = '12345678-0000-0000-0000-000000000002';
const asset = (name: string) => readFileSync(new URL('./image/' + name + '.sh', import.meta.url), 'utf8');

test('image publishing accepts the webhook and optional model identities in the selected resource group', () => {
    const ids: Record<string, object> = { [identity]: {} };
    const group = {
        id: base + '/providers/Microsoft.App/sandboxGroups/group', location: 'West Europe',
        identity: { type: 'UserAssigned', userAssignedIdentities: ids }
    };
    const run = (cmd: string) => cmd === 'account' ? { id: subscription, environmentName: 'AzureCloud' } : group;
    assert.deepEqual(target('rg', 'group', run), {
        endpoint: 'https://management.westeurope.azuredevcompute.io' + base + '/sandboxGroups/group', identities: [identity], subscription
    });
    assert.throws(() => target('rg', '../group', run), /names/);
    for (const bad of [identity.toUpperCase(), model.replace('/rg/', '/other/'), model + '/other', model + '!', model.replace('/foundry-', '/_bad-')]) {
        ids[bad] = {};
        assert.throws(() => target('rg', 'group', run), /identities/);
        delete ids[bad];
    }
    for (let i = 1; i <= 8; i++) ids[model + i] = {};
    assert.deepEqual(target('rg', 'group', run).identities, Object.keys(ids));
    ids[model + '9'] = {};
    assert.throws(() => target('rg', 'group', run), /dedicated Foundry/);
    group.identity.userAssignedIdentities = {};
    assert.throws(() => target('rg', 'group', run), /dedicated Foundry/);
});

function fixture(fault?: 'busy' | 'guest' | 'stage' | 'open' | 'ownership' | 'public' | 'missing' | 'duplicate' | 'late',
    identities = [identity]) {
    let vm: any, disk: any;
    const events: string[] = [];
    async function request(path: string, method?: string, data?: any) {
        if (path === 'sandboxes' && !method) return { value: fault === 'busy' ? [{}] : [] };
        if (path === 'sandboxes' && method === 'POST') {
            assert.deepEqual(data.ports, []);
            assert.deepEqual(data.identitySettings, identities.map(id => ({ identity: id, lifecycle: 'None' })));
            assert.equal(data.egressPolicy.defaultAction, 'Deny');
            if (fault === 'guest') data.identitySettings[0].lifecycle = 'All';
            if (fault === 'missing') data.identitySettings.pop();
            if (fault === 'duplicate') data.identitySettings[1] = data.identitySettings[0];
            data.identitySettings.reverse();
            vm = { id: builder, state: 'Running', ...structuredClone(data) };
            return vm;
        }
        if (path === 'diskimages/' + image) return disk;
        assert.equal(path.split('/').slice(0, 2).join('/'), 'sandboxes/' + builder);
        if (!method) return vm;
        if (method === 'DELETE') {
            events.push('delete');
            vm = undefined;
            return;
        }
        if (path.endsWith('/egresspolicy')) {
            events.push(data.rules.length ? 'allow' : 'deny');
            if (data.rules.length) {
                assert.deepEqual(data.rules.map((r: any) => r.match.host),
                    ['update.code.visualstudio.com', 'vscode.download.prss.microsoft.com']);
            } else if (fault === 'open') data.defaultAction = 'Allow';
            vm.egressPolicy = { http: data };
            return vm.egressPolicy;
        }
        if (path.endsWith('/executeShellCommand')) {
            const phase = data.command.match(/bash stage (\w+)/)?.[1];
            if (phase) events.push(phase);
            if (fault === 'ownership') vm.labels.run = 'another-builder';
            if (fault === 'late' && phase === 'offline') vm.identitySettings[0].lifecycle = 'All';
            return { exitCode: 0, stdout: phase ? 'started' : fault === 'stage' ? '1' : '0' };
        }
        assert(path.endsWith('/commit'));
        events.push('commit');
        disk = { id: image, labels: data.labels, isPublic: fault === 'public', status: { state: 'Ready' } };
        return { diskImage: disk };
    }
    return {
        events, run: () => build(request, identities, { pins: 'fixture', files: { stage: Buffer.from('test') } },
            async () => {}, () => {})
    };
}

test('no group identity is available to the builder, including at image commit', async () => {
    const identities = [identity, model];
    await assert.rejects(fixture(undefined, []).run(), /identities/);
    await assert.rejects(fixture(undefined, [identity, identity]).run(), /identities/);
    assert.equal(await fixture(undefined, identities).run(), image);
    for (const fault of ['missing', 'duplicate', 'guest', 'late'] as const) {
        const scenario = fixture(fault, identities);
        await assert.rejects(scenario.run(), /Unsafe image builder configuration/);
        assert(!scenario.events.includes('commit'));
        assert.equal(scenario.events.at(-1), 'delete');
    }
});

test('download narrowly, restore deny before offline extraction, commit only a private disk and remove the builder', async () => {
    const { run, events } = fixture();
    assert.equal(await run(), image);
    assert.deepEqual(events, ['allow', 'downloads', 'deny', 'offline', 'commit', 'delete']);
    for (const fault of ['busy', 'guest', 'stage', 'open', 'ownership', 'public'] as const) {
        const scenario = fixture(fault);
        await assert.rejects(scenario.run(), fault);
        assert.equal(scenario.events.includes('delete'), !['busy', 'ownership'].includes(fault));
        assert.equal(scenario.events.includes('commit'), fault === 'public');
        if (fault === 'stage') assert.deepEqual(scenario.events, ['allow', 'downloads', 'deny', 'delete']);
    }
});

test('offline stage requires bundled Copilot and a readable ACA CA before the image is ready',
    { skip: process.platform === 'win32' }, t => {
        const home = mkdtempSync(join(tmpdir(), 'ahp-image-copilot-'));
        t.after(() => rmSync(home, { recursive: true, force: true }));
        const commit = 'c'.repeat(40);
        const base = join(home, '.vscode');
        const server = join(base, 'cli/servers/Stable-' + commit + '/server');
        const runtime = join(server, 'node_modules/@microsoft/copilot-sdk-linux-x64/prebuilds/linux-x64');
        const cert = '/usr/local/share/ca-certificates/adc-proxy-ca.crt';
        const stage = asset('stage').split("<<'STAGE'\n")[1].split('\nSTAGE\n')[0].replace(cert, '"$HOME/ca.crt"');
        // Stub extraction only. The same shell block checks the pinned server layout as the sandbox user.
        const run = () => {
            writeFileSync(join(base, 'code'), '#!/bin/bash\necho ' + commit + '\n', { mode: 0o700 });
            return spawnSync('bash', ['-seu', '--', commit], { cwd: home, env: { HOME: home, PATH: process.env.PATH },
                input: 'tar() { :; }\n' + stage });
        };
        for (const dir of ['bin', 'out/vs/platform/agentHost/node', 'node_modules/@microsoft/copilot-sdk']) {
            mkdirSync(join(server, dir), { recursive: true });
        }
        mkdirSync(runtime, { recursive: true });
        mkdirSync(join(home, '.copilot'));
        writeFileSync(join(server, 'bin/code-server'), '', { mode: 0o700 });
        writeFileSync(join(server, 'out/vs/platform/agentHost/node/agentHostMain.js'), '');
        writeFileSync(join(server, 'node_modules/@microsoft/copilot-sdk/package.json'), '{}');
        for (const name of ['copilot-launcher', 'copilot-runtime']) {
            assert.notEqual(run().status, 0);
            writeFileSync(join(runtime, name), '', { mode: 0o700 });
        }
        assert.notEqual(run().status, 0);
        writeFileSync(join(home, 'ca.crt'), 'fixture');
        assert.equal(run().status, 0);
        assert.deepEqual(JSON.parse(readFileSync(join(home, '.copilot/settings.json'), 'utf8')),
            { includeCoAuthoredBy: true, disableAllHooks: true });
        const start = asset('start');
        assert(start.includes('NODE_EXTRA_CA_CERTS=' + cert));
        assert(start.includes('--no-new-privs') && start.includes('env -i HOME=/home/acadev'));
        assert(!/GITHUB_TOKEN|COPILOT_GITHUB_TOKEN|OPENAI_API_KEY|AZURE_CLIENT_SECRET|npm install/.test(start));
    });

test('checkout is one-shot, binds the repository and starts the host only after a successful clone',
    { skip: process.platform === 'win32' }, async t => {
        const folder = mkdtempSync(join(tmpdir(), 'ahp-image-'));
        t.after(() => rmSync(folder, { recursive: true, force: true }));
        const run = (url: string) => spawnSync('bash', [join(folder, 'checkout'), url], { encoding: 'utf8' });
        const repo = 'https://dev.azure.com/org/project/_git/repo';
        for (const name of ['checkout', 'clone', 'start', 'stage', 'status']) {
            execFileSync('bash', ['-n'], { input: asset(name) });
        }
        // Stub the guest OS and the long-running clone. This test never calls Git or ACA.
        const local = (name: string) => asset(name).replaceAll('/run/ahp-checkout', folder + '/state')
            .replaceAll('/opt/ahp/', folder + '/').replaceAll('/run/ahp-activation', folder + '/activation');
        writeFileSync(join(folder, 'checkout'), local('checkout'));
        writeFileSync(join(folder, 'clone'), '#!/bin/bash\ncd "' + folder + '/state"\necho clone >> count\ntouch ready\n', { mode: 0o700 });
        for (const bad of [repo + '?token=x', repo + '/../repo', repo + ';echo', repo.replace('https://', 'https://user@')]) {
            assert.notEqual(run(bad).status, 0, bad);
        }
        assert.notEqual(spawnSync('bash', ['-c', local('start')], { input: 'f'.repeat(64) }).status, 0);
        assert.equal(run(repo).stdout, 'starting\n');
        for (let i = 0; i < 100 && run(repo).stdout !== 'ready\n'; i++) await pause(10);
        assert.equal(run(repo).stdout, 'ready\n');
        assert.notEqual(run(repo + '2').status, 0);
        assert.equal(readFileSync(join(folder, 'state/count'), 'utf8'), 'clone\n');
        for (const guard of ['--reuid=acadev', '--no-new-privs env -i', 'GIT_TERMINAL_PROMPT=0', 'GIT_ALLOW_PROTOCOL=https',
            'GIT_SSL_CAINFO=', 'core.hooksPath=/dev/null', 'http.followRedirects=false', 'remote.origin.url', 'git remote get-url --push']) {
            assert(asset('clone').includes(guard));
        }
        assert(!asset('stage').includes('git init'));
    });

test('clone retries an empty folder and preserves a credential-free origin in a local Git fixture',
    { skip: process.platform === 'win32' }, t => {
        const cwd = mkdtempSync(join(tmpdir(), 'ahp-git-'));
        t.after(() => rmSync(cwd, { recursive: true, force: true }));
        mkdirSync(join(cwd, 'workspace'));
        const repo = 'https://dev.azure.com/org/project/_git/repo';
        // Restrict Git itself to local files. Rewrite only the clone's transport
        // so the real startup checks still see the original HTTPS address.
        const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' };
        const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
        git('init', '--quiet', '--initial-branch=main', 'fixture');
        git('-C', 'fixture', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
            'commit', '--quiet', '--allow-empty', '-m', 'Fixture');
        const clone = asset('clone').split("<<'CLONE'\n")[1].split('\nCLONE\n')[0].replaceAll('/workspace', './workspace');
        const script = [
            'sleep() { test "$1" = 6; }',
            'git() {',
            '    if [[ "$*" == *"clone --quiet"* ]]; then',
            '        echo attempt >> attempts',
            '        if [[ $(wc -l < attempts) -eq 1 ]]; then return 1; fi',
            '        command git -c "url.$PWD/fixture.insteadOf=$repo" "$@"',
            '    else command git "$@"; fi',
            '}',
            clone
        ].join('\n');
        const run = () => spawnSync('bash', ['-seu', '--', repo], { cwd, env: { ...env, repo }, input: script });
        assert.equal(run().status, 0);
        assert.equal(git('-C', 'workspace', 'remote', 'get-url', 'origin'), repo);
        assert.equal(git('-C', 'workspace', 'config', 'http.followRedirects'), 'false');
        assert.equal(git('-C', 'workspace', 'config', 'core.hooksPath'), '/dev/null');
        assert.notEqual(run().status, 0);
        assert.equal(readFileSync(join(cwd, 'attempts'), 'utf8'), 'attempt\nattempt\n');
    });
