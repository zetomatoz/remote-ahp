// Run once as the lab operator. Only the fixed, reviewed .NET sample is added to this private disk.
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { setTimeout as pause } from 'node:timers/promises';
import { aca, profile, tag, guid, waitFor } from './lab.mts';

const read = (name: string) => readFile(new URL(name, import.meta.url));
const pkg = '../../packages/aca-provisioning/';
const pins = (await read(pkg + 'assets/stage-host.sh')).toString();
const commit = pins.match(/^commit=([a-f0-9]{40})$/m)?.[1];
const cli = pins.match(/^fetch cli-linux-x64 ([a-f0-9]{64})$/m)?.[1];
const server = pins.match(/^fetch server-linux-x64 ([a-f0-9]{64})$/m)?.[1];
assert(commit && cli && server, 'Check the pinned CLI and server downloads.');
const assets = {
    start: await read('host-start.sh'),
    status: await read('host-status.sh'),
    stage: await read('host-stage.sh'),
    'ingress.mjs': await read(pkg + 'dist/ingress.js'),
    'Hello.csproj': await read('../dotnet/Hello.csproj'),
    'Program.cs': await read('../dotnet/Program.cs')
};

const builder =
    process.argv[2] ||
    (
        await aca('sandboxes', 'POST', {
            ...profile,
            labels: { ...profile.labels, role: 'host-builder' },
            sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } }
        })
    ).id;
assert(guid.test(builder));
console.log('Builder', builder);
const path = 'sandboxes/' + builder;
async function verify() {
    const vm = await aca(path);
    assert.equal(vm.labels?.['remote-ahp'], tag);
    assert.equal(vm.labels?.role, 'host-builder');
    assert(!vm.ports?.length && !vm.connections?.length && !vm.volumes?.length);
    return vm.state === 'Running';
}
await waitFor(verify);

async function exec(command: string) {
    const result = await aca(path + '/executeShellCommand', 'POST', { command });
    assert.equal(result.exitCode, 0, String(result.stderr ?? 'Guest command failed').slice(-300));
    return result.stdout.trim() as string;
}
const hosts = ['update.code.visualstudio.com', 'vscode.download.prss.microsoft.com', 'api.nuget.org'];
async function network(allowed: string[]) {
    const policy = await aca(path + '/egresspolicy', 'POST', {
        defaultAction: 'Deny',
        rules: allowed.map((host, i) => ({
            name: 'download-' + i,
            match: { host, scheme: 'https', methods: ['GET', 'HEAD'] },
            action: { type: 'Allow' }
        }))
    });
    const http = policy.http ?? policy;
    assert.equal(http.defaultAction, 'Deny');
    assert(!http.hostRules?.length && !http.defaultForward);
    assert.equal(http.enforcementMode ?? 'Enforced', 'Enforced');
    assert.equal(http.trafficInspection ?? 'Full', 'Full');
    assert.equal(http.rules?.length ?? 0, allowed.length);
    for (const rule of http.rules ?? []) {
        assert(allowed.includes(rule.match.host) && rule.match.scheme === 'https');
        assert.deepEqual([...rule.match.methods].sort(), ['GET', 'HEAD']);
        assert.equal(rule.action.type, 'Allow');
        assert(!rule.hookRef && !rule.proxyActions?.length);
    }
    await pause(5000);
}
async function stage(phase: 'downloads' | 'offline') {
    console.log('Preparing', phase);
    const started = await exec(
        `cd /opt/ahp && rm -f result && (nohup bash -c 'bash stage ${phase} ${commit} ${cli} ${server}; echo $? >result' >build.log 2>&1 </dev/null & echo started)`
    );
    assert.equal(started, 'started');
    await waitFor(async () => {
        const result = await exec('cd /opt/ahp && (cat result 2>/dev/null || echo waiting)');
        if (result === 'waiting') return false;
        if (result !== '0') {
            const step = await exec('cd /opt/ahp && (cat step 2>/dev/null || echo prerequisites)');
            throw Error(
                'Image preparation failed at ' + step + '. Inspect /opt/ahp/build.log on the labelled builder.'
            );
        }
        return true;
    }, 180);
}

await exec('install -d -m755 /opt/ahp');
for (const [name, bytes] of Object.entries(assets)) {
    const content = gzipSync(bytes).toString('base64');
    await exec(`cd /opt/ahp && echo '${content}' | base64 -d | gzip -d > ${name} && chmod 755 ${name}`);
}
try {
    await network(hosts);
    await stage('downloads');
} finally {
    await network([]);
}
await stage('offline');
await exec('cd /opt/ahp && rm -f result build.log step stage');
assert(await verify());
const disk = (
    await aca(path + '/commit', 'POST', {
        labels: { ...profile.labels, name: 'ahphost' + tag }
    })
).diskImage;
assert(guid.test(disk.id));
console.log('Disk', disk.id);
await waitFor(async () => {
    const image = await aca('diskimages/' + disk.id);
    assert.equal(image.labels?.['remote-ahp'], tag);
    assert.notEqual(image.status.state, 'Failed');
    return image.status.state === 'Ready';
}, 180);
assert(await verify());
await aca(path, 'DELETE');
console.log('Ready', disk.id);
