import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { setTimeout as pause } from 'node:timers/promises';

const { run, sub } = process.env;
export const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
assert(run && /^[a-f0-9]{12}$/.test(run) && sub && guid.test(sub));
export const tag = run;
export const rg = 'rg-ahp-pilot-' + run;
export const service = 'ahpgw' + run;
export const group = 'ahpsg' + run;
export const arm = 'https://management.azure.com/subscriptions/' + sub + '/resourceGroups/' + rg;
export const providers = arm + '/providers/';
export const gateway = providers + 'Microsoft.ApiManagement/service/' + service;
export const audience = 'https://management.azuredevcompute.io';
export const endpoint =
    'https://management.eastus2.azuredevcompute.io/subscriptions/' +
    sub +
    '/resourceGroups/' +
    rg +
    '/sandboxGroups/' +
    group;
export const version = '?api-version=2026-09-01-preview';
export const profile = {
    labels: { 'remote-ahp': tag },
    ports: [],
    resources: { cpu: '2000m', memory: '4096Mi' },
    lifecycle: {
        autoSuspendPolicy: { enabled: true, interval: 900, mode: 'Disk' },
        autoDeletePolicy: { enabled: true, deleteIntervalInSeconds: 3600, trigger: 'AfterCreation' }
    },
    egressPolicy: { defaultAction: 'Deny' }
};
const az = (...args: string[]) =>
    JSON.parse(
        execFileSync('az', [...args, '--subscription', sub!, '-o', 'json'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
        })
    );
const scope = az('group', 'show', '-g', rg);
assert.equal(scope.tags.remoteAhpPilot, run);
export const tenant = az('account', 'show').tenantId as string;
assert(guid.test(tenant));
const tokens = new Map<string, string>();
export async function request(url: string, method = 'GET', body?: object, allowed = [200, 201, 202, 204]) {
    const target = new URL(url);
    assert(!target.username && !target.password && target.protocol === 'https:');
    assert(target.href.startsWith(arm + '/') || target.href.startsWith(endpoint + '/') || target.href.startsWith(endpoint + 'git/'));
    const resource = target.hostname === 'management.azure.com' ? 'https://management.azure.com/' : audience;
    if (!tokens.has(resource))
        tokens.set(resource, az('account', 'get-access-token', '--resource', resource).accessToken);
    const response = await fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(90000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens.get(resource) },
        body: body && JSON.stringify(body)
    });
    const data = await response.text();
    const value = data && !data.startsWith('<') ? JSON.parse(data) : undefined;
    if (!allowed.includes(response.status)) {
        const error = value?.error ?? value;
        throw new Error(
            method +
                ' ' +
                target.pathname +
                ' ' +
                response.status +
                ' ' +
                JSON.stringify([error?.code, error?.message, error?.details]).slice(0, 1200)
        );
    }
    return value;
}
export const aca = (route: string, method = 'GET', body?: object) =>
    request(endpoint + '/' + route + version, method, body);
export async function waitFor(check: () => Promise<boolean>, attempts = 90) {
    for (let i = 0; i < attempts; i++) {
        if (await check()) return;
        await pause(3000);
    }
    throw Error('Timed out');
}
