// Run as the image publisher in an empty, platform-controlled group before enabling the gateway.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const audience = 'https://management.azuredevcompute.io';
const downloads = ['update.code.visualstudio.com', 'vscode.download.prss.microsoft.com'];
class BuildError extends Error {}
function check(value: unknown, message: string): asserts value {
    if (!value) throw new BuildError(message);
}

function checkIdentities(ids: readonly string[]) {
    check(ids.length >= 1 && ids.length <= 9 && new Set(ids.map(id => id.toLowerCase())).size === ids.length,
        'Use one webhook identity and up to eight dedicated Foundry identities.');
}

function az(...args: string[]) {
    return JSON.parse(execFileSync('az', [...args, '--only-show-errors', '-o', 'json'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000
    }));
}

export function target(rg: string, group: string, run = az) {
    check(/^[\w.-]{1,90}$/.test(rg) && !rg.endsWith('.') && /^[a-z0-9][a-z0-9-]{0,62}$/i.test(group),
        'Check the resource group and sandbox group names.');
    const account = run('account', 'show');
    check(account.environmentName === 'AzureCloud' && guid.test(account.id), 'Select the intended Azure public cloud subscription.');
    const base = '/subscriptions/' + account.id + '/resourceGroups/' + rg;
    const id = base + '/providers/Microsoft.App/sandboxGroups/' + group;
    const source = run('rest', '--url', 'https://management.azure.com' + id + '?api-version=2026-07-01',
        '--subscription', account.id);
    const region = source.location.toLowerCase().replaceAll(' ', '');
    check(source.id.toLowerCase() === id.toLowerCase() && /^[a-z][a-z0-9]{1,62}$/.test(region),
        'Unexpected group or region.');
    const identities = Object.keys(source.identity?.userAssignedIdentities ?? {});
    const prefix = base + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/';
    // The builder never uses the webhook identity or any of the optional per-developer model identities.
    checkIdentities(identities);
    check(source.identity?.type === 'UserAssigned' &&
        identities.every(id => id.toLowerCase().startsWith(prefix.toLowerCase()) && /^[a-z0-9][a-z0-9_-]{2,127}$/i.test(id.slice(prefix.length))),
        'Use dedicated user-assigned identities in the same resource group.');
    const endpoint = 'https://management.' + region + '.azuredevcompute.io' + base + '/sandboxGroups/' + group;
    return { endpoint, identities, subscription: account.id as string };
}

type Request = (path: string, method?: 'POST' | 'DELETE', payload?: object) => Promise<any>;
function client({ endpoint, subscription }: ReturnType<typeof target>): Request {
    const token = az('account', 'get-access-token', '--subscription', subscription, '--resource', audience).accessToken;
    check(token, 'Sign in to Azure CLI as the image publisher.');
    return async (path, method, payload) => {
        const result = await fetch(endpoint + '/' + path + '?api-version=2026-09-01-preview', {
            method: method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(90000),
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: payload && JSON.stringify(payload)
        });
        if (result.status === 404 && !method) return undefined;
        check(result.ok, 'ACA ' + (method ?? 'GET') + ' ' + path + ' failed (' + result.status + ').');
        if (method !== 'DELETE') return await result.json();
    };
}

async function assets() {
    const read = (name: string) => readFile(new URL(name, import.meta.url));
    const library = '../../../packages/aca-provisioning/';
    const pins = (await read(library + 'assets/stage-host.sh')).toString();
    const commit = pins.match(/^commit=([a-f0-9]{40})$/m)?.[1];
    const cli = pins.match(/^fetch cli-linux-x64 ([a-f0-9]{64})$/m)?.[1];
    const server = pins.match(/^fetch server-linux-x64 ([a-f0-9]{64})$/m)?.[1];
    check(commit && cli && server, 'Check the pinned CLI and server archives.');
    const files: Record<string, Buffer> = { 'ingress.mjs': await read(library + 'dist/ingress.js') };
    for (const script of ['stage', 'checkout', 'clone', 'start', 'status']) files[script] = await read(script + '.sh');
    return { pins: [commit, cli, server].join(' '), files };
}

function verifyPolicy(response: any, allowed: string[]) {
    check(!response?.validationWarnings?.length && [response?.transportRules, response?.tds, response?.postgres]
        .every(policy => !policy || (!policy.rules?.length && policy.defaultAction === 'Deny')), 'Unexpected non-HTTP egress.');
    if (response?.http && (response.defaultAction || response.rules?.length || response.hostRules?.length)) {
        verifyPolicy({ ...response, http: undefined }, allowed);
    }
    const http = response?.http ?? response;
    check(http?.defaultAction === 'Deny' && !http.defaultForward && !http.hostRules?.length &&
        (http.enforcementMode ?? 'Enforced') === 'Enforced' && (http.trafficInspection ?? 'Full') === 'Full' &&
        (http.rules?.length ?? 0) === allowed.length && allowed.every(host => http.rules.some((rule: any) =>
            rule.match.host === host && rule.match.scheme === 'https' && [...rule.match.methods].sort().join(',') === 'GET,HEAD' &&
            rule.action.type === 'Allow' && !rule.hookRef && !rule.proxyActions?.length)), 'Unexpected image builder egress.');
}

export async function build(aca: Request, attached: readonly string[], bundle: Awaited<ReturnType<typeof assets>>,
    sleep = (ms: number) => pause(ms), log = console.log) {
    const identities = [...attached];
    checkIdentities(identities);
    async function waitFor(checkReady: () => Promise<boolean>) {
        for (let attempt = 0; attempt < 180; attempt++) {
            if (await checkReady()) return;
            await sleep(3000);
        }
        throw new BuildError('Timed out waiting for ACA.');
    }
    const list = await aca('sandboxes');
    check(!list.nextLink && list.value?.length === 0, 'Drain the dedicated group before publishing.');
    const labels = { 'remote-ahp': 'enterprise-builder', run: randomUUID() };
    log('Builder run', labels.run);
    const created = await aca('sandboxes', 'POST', {
        labels, ports: [], resources: { cpu: '2000m', memory: '4096Mi' },
        sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } },
        lifecycle: { autoSuspendPolicy: { enabled: false },
            autoDeletePolicy: { enabled: true, deleteIntervalInSeconds: 3600, trigger: 'AfterCreation' } },
        identitySettings: identities.map(identity => ({ identity, lifecycle: 'None' })),
        egressPolicy: { defaultAction: 'Deny', trafficInspection: 'Full', rules: [] }
    });
    const id = created.id;
    check(guid.test(id), 'No valid builder ID. Inspect the group using the run label.');
    log('Builder', id);
    const path = 'sandboxes/' + id;
    function owned(vm: any) {
        check(vm?.id === id && vm.labels?.['remote-ahp'] === labels['remote-ahp'] && vm.labels?.run === labels.run,
            'Builder identity changed. Inspect the group before cleanup.');
    }
    function isolated(vm: any) {
        owned(vm);
        const settings = vm.identitySettings;
        check(Array.isArray(settings) && settings.length === identities.length &&
            identities.every(id => settings.some(s => s.identity?.toLowerCase() === id.toLowerCase() &&
                s.lifecycle?.toLowerCase() === 'none')) && !vm.ports?.length && !vm.connections?.length &&
            !vm.volumes?.length, 'Unsafe image builder configuration.');
        verifyPolicy(vm.egressPolicy, []);
    }
    async function exec(command: string) {
        const result = await aca(path + '/executeShellCommand', 'POST', { command });
        check(result.exitCode === 0, 'Image setup command failed.');
        return result.stdout?.trim();
    }
    async function network(allowed: string[]) {
        const result = await aca(path + '/egresspolicy', 'POST', {
            defaultAction: 'Deny', trafficInspection: 'Full',
            rules: allowed.map((host, i) => ({
                name: 'download-' + i, match: { host, scheme: 'https', methods: ['GET', 'HEAD'] },
                action: { type: 'Allow' }
            }))
        });
        verifyPolicy(result, allowed);
        await sleep(5000);
    }
    async function stage(phase: 'downloads' | 'offline') {
        log('Preparing', phase);
        const started = await exec("cd /opt/ahp && rm -f result && (nohup bash -c 'bash stage " +
            phase + ' ' + bundle.pins + "; echo $? >result' >build.log 2>&1 </dev/null & echo started)");
        check(started === 'started', 'Failed to start the ' + phase + ' stage.');
        await waitFor(async () => {
            const code = await exec('cd /opt/ahp && (cat result 2>/dev/null || echo waiting)');
            check(code === 'waiting' || code === '0', 'Image preparation failed during ' + phase + '.');
            return code === '0';
        });
    }
    try {
        isolated(created);
        await waitFor(async () => {
            const vm = await aca(path);
            isolated(vm);
            return vm.state === 'Running';
        });
        await exec('install -d -m755 /opt/ahp');
        for (const [name, bytes] of Object.entries(bundle.files)) {
            const data = gzipSync(bytes).toString('base64');
            await exec("cd /opt/ahp && echo '" + data + "' | base64 -d | gzip -d > " + name + ' && chmod 755 ' + name);
        }
        try {
            await network(downloads);
            await stage('downloads');
        } finally {
            await network([]);
        }
        await stage('offline');
        await exec('cd /opt/ahp && rm -f result build.log step stage');
        isolated(await aca(path));
        const imageLabels = { 'remote-ahp': 'enterprise-v1', run: labels.run };
        const disk = (await aca(path + '/commit', 'POST', { labels: imageLabels })).diskImage;
        check(guid.test(disk.id), 'Missing committed image ID. Inspect the group using the run label.');
        log('Committed disk', disk.id);
        await waitFor(async () => {
            const image = await aca('diskimages/' + disk.id);
            check(image?.id === disk.id && image.labels?.run === labels.run && image.labels?.['remote-ahp'] === 'enterprise-v1' &&
                image.isPublic !== true && image.status?.state !== 'Failed', 'Unexpected private disk response.');
            return image.status.state === 'Ready';
        });
        return disk.id as string;
    } finally {
        const vm = await aca(path);
        if (vm) {
            owned(vm);
            await aca(path, 'DELETE');
            await waitFor(async () => !await aca(path));
        }
        log('Builder removed', id);
    }
}

if (import.meta.main) {
    try {
        check(process.argv.length === 4, 'Usage: node infra/enterprise/image/build.mts <resource-group> <sandbox-group>');
        const source = target(process.argv[2], process.argv[3]);
        console.log('Publishing to', source.endpoint);
        const id = await build(client(source), source.identities, await assets());
        console.log('Ready. Use diskImageId', id);
    } catch (error) {
        console.error(error instanceof BuildError ? error.message : 'Check Azure CLI, publisher permissions and the compiled ingress.');
        console.error('After a failure, inspect any builder or disk with the printed run label before retrying.');
        process.exitCode = 1;
    }
}
