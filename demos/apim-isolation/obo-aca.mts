// Trusted operator for disposable OBO inference tests. No workstation or model token enters the guest.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import {
    DATA_PLANE_SCOPE, endpointForRegion, isRestError, SandboxGroupClient,
    type CreateSandboxRequest, type EgressPolicy, type Sandbox, type SandboxesOperations
} from '../../packages/aca-provisioning/node_modules/@azure/containerapps-sandbox/dist/esm/index.js';
import { verifyHookPolicy } from './hook-aca.mts';

export interface Pilot {
    run: string; sub: string; tenant: string; rg: string; group: string; region?: string;
    owner: string; miId: string; account: string; deployment: string;
}
export interface Hook { endpoint: string; resource: string }
export interface Evidence {
    startedAt: string; endedAt: string; status: number; matched: boolean;
    requestId?: string; apimRequestId?: string; correlationId?: string;
    usage?: { input_tokens: number; output_tokens: number; total_tokens: number };
}

const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const path = '/openai/v1/responses';
const lifetime = 10800;
const closed = { defaultAction: 'Deny', trafficInspection: 'Full', rules: [] } satisfies EgressPolicy;
const armPath = (p: Pilot) => '/subscriptions/' + p.sub + '/resourceGroups/' + p.rg + '/providers/';
const host = (p: Pilot) => p.account + '.services.ai.azure.com';

function validate(p: Pilot) {
    assert(/^[a-f0-9]{12}$/.test(p.run) && [p.sub, p.owner, p.tenant].every(x => guid.test(x)));
    assert(/^[a-z0-9_-]{1,80}$/i.test(p.rg) && /^[a-z0-9-]{1,63}$/.test(p.group));
    assert(/^[a-z][a-z0-9]{1,40}$/.test(p.region ?? 'eastus2'));
    const prefix = armPath(p) + 'Microsoft.ManagedIdentity/userAssignedIdentities/';
    assert(p.miId.toLowerCase().startsWith(prefix.toLowerCase()) && /^[\w-]{3,128}$/.test(p.miId.slice(prefix.length)));
    assert(/^[a-z0-9][a-z0-9-]{0,62}$/.test(p.account) && /^[\w.-]{1,64}$/.test(p.deployment));
}

export function responsePolicy(p: Pilot, hook: Hook) {
    validate(p);
    const origin = 'https://ahpgw' + p.run + '.azure-api.net';
    assert(hook.endpoint.startsWith(origin) && /^(\/[\w-]+)+$/.test(hook.endpoint.slice(origin.length)));
    assert(hook.resource.startsWith('api://') && guid.test(hook.resource.slice(6)));
    return {
        ...closed,
        rules: [{
            name: 'foundry-responses',
            match: { scheme: 'https', host: host(p), path, methods: ['POST'], normalizePath: true },
            hookRef: {
                endpoint: hook.endpoint, failBehavior: 'Deny', timeoutMs: 10000,
                authHeaders: [{
                    name: 'Authorization', operation: 'Set',
                    valueRef: { managedIdentityRef: {
                        type: 'UserAssigned', identityResourceId: p.miId, resource: hook.resource, format: 'Bearer {value}'
                    } }
                }]
            }
        }]
    } satisfies EgressPolicy;
}

function token(p: Pilot, resource: string) {
    const data = JSON.parse(execFileSync('az', [
        'account', 'get-access-token', '--subscription', p.sub, '--resource', resource, '-o', 'json'
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 45000 }));
    assert(data.tenant === p.tenant && data.subscription === p.sub && data.accessToken && data.expires_on > Date.now() / 1000);
    return { token: String(data.accessToken), expiresOnTimestamp: Number(data.expires_on) * 1000 };
}

// New client per operation so a long wait between probes never reuses an expired CLI session token.
export async function connect(p: Pilot) {
    validate(p);
    const region = p.region ?? 'eastus2';
    const url = 'https://management.azure.com' + armPath(p) + 'Microsoft.App/sandboxGroups/' + p.group;
    const res = await fetch(url + '?api-version=2026-07-01', {
        redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + token(p, 'https://management.azure.com/').token }
    });
    assert(res.ok, 'Cannot verify ACA group.');
    const group = await res.json() as any;
    const ids = Object.keys(group.identity?.userAssignedIdentities ?? {});
    assert(group.tags?.remoteAhpPilot === p.run && group.location === region &&
        group.identity?.type === 'UserAssigned' && ids.length === 1 && ids[0].toLowerCase() === p.miId.toLowerCase(),
        'Unexpected group or managed identity.');
    const client = new SandboxGroupClient({
        async getToken(scopes) {
            assert([scopes].flat().join(' ') === DATA_PLANE_SCOPE);
            return token(p, DATA_PLANE_SCOPE.slice(0, -'/.default'.length));
        }
    }, endpointForRegion(region), p.sub, p.rg, p.group, { retryOptions: { maxRetries: 0 } });
    client.pipeline.removePolicy({ name: 'logPolicy' });
    client.pipeline.removePolicy({ name: 'redirectPolicy' });
    return client.sandboxes;
}

function options() { return { abortSignal: AbortSignal.timeout(90000) }; }

function owned(p: Pilot, vm: Sandbox, id: string) {
    assert(guid.test(id) && vm.id === id && vm.labels?.['remote-ahp'] === p.run &&
        vm.labels.role === 'obo-aca' && vm.labels.tenant === p.tenant && vm.labels.owner === p.owner,
        'Sandbox ownership mismatch.');
}

export async function running(api: SandboxesOperations, p: Pilot, id: string) {
    assert(guid.test(id));
    const vm = await api.get(id, options());
    owned(p, vm, id);
    const settings = vm.identitySettings;
    const expiry = vm.lifecycle?.autoDelete;
    assert(vm.state === 'Running' && settings?.length === 1 && settings[0].lifecycle === 'None' &&
        settings[0].identity.toLowerCase() === p.miId.toLowerCase() &&
        expiry?.enabled && expiry.trigger === 'AfterCreation' && expiry.deleteIntervalSeconds === lifetime &&
        !vm.lifecycle?.autoSuspend?.enabled && !vm.ports?.length && !vm.connections?.length &&
        !vm.gatewayConnections?.length && !vm.credentialRefs?.length && !vm.volumes?.length &&
        !(await api.listPorts(id, options())).ports.length, 'Unexpected sandbox configuration.');
    return vm;
}

async function cleanup(api: SandboxesOperations, p: Pilot, id: string) {
    assert(guid.test(id));
    for (let i = 0; i < 45; i++) {
        try {
            const vm = await api.get(id, options());
            owned(p, vm, id);
            if (!i) await api.delete(id, options());
        } catch (error) {
            if (isRestError(error) && error.statusCode === 404) return;
            throw error;
        }
        await pause(2000);
    }
    throw Error('Sandbox deletion unconfirmed.');
}

// Never include an SDK request, command output, or returned policy in an exception.
async function operate<T>(p: Pilot, phase: string, work: (api: SandboxesOperations) => Promise<T>) {
    try { return await work(await connect(p)); }
    catch (error) {
        const status = isRestError(error) ? error.statusCode : undefined;
        throw Error('OBO sandbox ' + phase + ' failed' + (status ? ' (HTTP ' + status + ')' : '') + '.');
    }
}

export function sandboxRequest(p: Pilot, nonce: string): CreateSandboxRequest {
    validate(p);
    assert(guid.test(nonce));
    return {
        labels: { 'remote-ahp': p.run, role: 'obo-aca', tenant: p.tenant, owner: p.owner, nonce },
        sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } },
        resources: { cpu: '1000m', memory: '2048Mi' },
        lifecycle: {
            autoDelete: { enabled: true, trigger: 'AfterCreation', deleteIntervalSeconds: lifetime },
            autoSuspend: { enabled: false }
        },
        identitySettings: [{ identity: p.miId, lifecycle: 'None' }],
        ports: [], egressPolicy: structuredClone(closed)
    };
}

export function create(p: Pilot): Promise<string> {
    return operate(p, 'creation', async api => {
        const nonce = randomUUID();
        for await (const vm of api.list(options())) {
            assert(vm.labels?.owner && guid.test(vm.labels.owner) && vm.labels.owner !== p.owner);
            owned({ ...p, owner: vm.labels.owner }, vm, vm.id);
        }
        let id: string | undefined;
        try {
            const vm = await api.create(sandboxRequest(p, nonce), options());
            owned(p, vm, vm.id);
            assert(vm.labels?.nonce === nonce);
            id = vm.id;
            for (let i = 0; i < 90; i++) {
                if ((await api.get(id, options())).state === 'Running') break;
                await pause(2000);
            }
            verifyHookPolicy((await running(api, p, id)).egressPolicy);
            return id;
        } catch (error) {
            if (!id) {
                for await (const vm of api.list({ ...options(), labels: { nonce } })) {
                    owned(p, vm, vm.id);
                    assert(!id && vm.labels?.nonce === nonce);
                    id = vm.id;
                }
            }
            if (id) await cleanup(api, p, id);
            throw error;
        }
    });
}

async function update(api: SandboxesOperations, p: Pilot, id: string, policy: ReturnType<typeof responsePolicy> | typeof closed) {
    await api.setEgressPolicy(id, policy, options());
    await pause(6000);
    verifyHookPolicy((await running(api, p, id)).egressPolicy, policy);
}

export function bind(p: Pilot, id: string, hook: Hook) {
    const policy = responsePolicy(p, hook);
    return operate(p, 'hook binding', async api => {
        await running(api, p, id);
        try { await update(api, p, id, policy); }
        catch (error) { await update(api, p, id, closed); throw error; }
    });
}

export function deny(p: Pilot, id: string) {
    return operate(p, 'egress closure', async api => {
        await running(api, p, id);
        await update(api, p, id, closed);
    });
}

export function remove(p: Pilot, id: string) {
    return operate(p, 'deletion', api => cleanup(api, p, id));
}

// This pure function also runs inside the guest under Node. Return a small allowlist only.
export function summarize(raw: string): Omit<Evidence, 'startedAt' | 'endedAt'> {
    const split = raw.lastIndexOf('\n');
    const status = Number(raw.slice(split + 1));
    if (split < 0 || !Number.isInteger(status) || status < 100 || status > 599) throw Error('No HTTP response.');
    const start = raw.indexOf('\r\n\r\n');
    if (start === -1) throw Error('Missing response headers.');
    const headers = raw.slice(0, start).split('\r\n');
    function header(...names: string[]) {
        for (const name of names) {
            const line = headers.find(line => line.toLowerCase().startsWith(name + ':'));
            const value = line?.slice(name.length + 1).trim();
            if (value && /^[\w-]{1,100}$/.test(value)) return value;
        }
    }
    const evidence: Omit<Evidence, 'startedAt' | 'endedAt'> = {
        status, matched: false,
        requestId: header('x-request-id', 'x-ms-request-id'),
        apimRequestId: header('apim-request-id'),
        correlationId: header('x-ms-correlation-request-id', 'x-ms-correlation-id', 'x-correlation-id')
    };
    if (status !== 200) return evidence;
    const response = JSON.parse(raw.slice(start + 4, split));
    const text = response.output?.filter((item: any) => item.type === 'message')
        .flatMap((item: any) => item.content).filter((item: any) => item.type === 'output_text')
        .map((item: any) => item.text).join('');
    evidence.matched = response.status === 'completed' && text?.trim() === 'PONG';
    const { input_tokens, output_tokens, total_tokens } = response.usage ?? {};
    if ([input_tokens, output_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
        evidence.usage = { input_tokens, output_tokens, total_tokens };
    }
    return evidence;
}

export function probeCommand(p: Pilot) {
    validate(p);
    const body = {
        model: p.deployment, input: 'Output exactly PONG with no punctuation.',
        max_output_tokens: 256, reasoning: { effort: 'minimal' }, stream: false, store: false, tools: [], tool_choice: 'none'
    };
    const args = [
        '-qsS', '--proto', '=https', '--max-time', '60', '--connect-timeout', '12',
        '--cacert', '/usr/local/share/ca-certificates/adc-proxy-ca.crt',
        '-H', 'Content-Type: application/json', '-H', 'Expect:', '--data-binary', '@-',
        '--dump-header', '-', '--write-out', '\n%{http_code}', 'https://' + host(p) + path
    ];
    return [
        'set -eu',
        'cd /tmp',
        "setpriv --reuid=nobody --regid=nogroup --clear-groups --no-new-privs env -i PATH=/usr/local/bin:/usr/bin:/bin node <<'PROBE'",
        summarize.toString(),
        "const run = require('node:child_process').spawnSync('curl', " + JSON.stringify(args) + ', {',
        "  timeout: 65000, maxBuffer: 262144, encoding: 'utf8', input: " + JSON.stringify(JSON.stringify(body)),
        '});',
        'if (run.status !== 0) process.exit(1);',
        'try { console.log(JSON.stringify(summarize(run.stdout))); } catch { process.exit(2); }',
        'PROBE'
    ].join('\n');
}

export function infer(p: Pilot, id: string, hook: Hook | null): Promise<Evidence> {
    const policy = hook ? responsePolicy(p, hook) : closed;
    return operate(p, 'inference', async api => {
        verifyHookPolicy((await running(api, p, id)).egressPolicy, policy);
        const startedAt = new Date().toISOString();
        const result = await api.exec(id, { command: probeCommand(p) }, options());
        const endedAt = new Date().toISOString();
        assert(result.exitCode === 0 && result.stdout.length <= 1024);
        const data = JSON.parse(result.stdout);
        assert(Number.isInteger(data.status) && data.status >= 100 && data.status <= 599 && typeof data.matched === 'boolean');
        const evidence: Evidence = { startedAt, endedAt, status: data.status, matched: data.matched };
        for (const key of ['requestId', 'apimRequestId', 'correlationId'] as const) {
            if (typeof data[key] === 'string' && /^[\w-]{1,100}$/.test(data[key])) evidence[key] = data[key];
        }
        if (data.usage) {
            const { input_tokens, output_tokens, total_tokens } = data.usage;
            assert([input_tokens, output_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0));
            evidence.usage = { input_tokens, output_tokens, total_tokens };
        }
        return evidence;
    });
}
