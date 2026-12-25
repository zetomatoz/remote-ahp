// Developer path. This file never requests the management credential or looks up the Azure resource group.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';

const { sub, run, apiId, operator } = process.env;
export const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
assert(sub && guid.test(sub) && run && /^[a-f0-9]{12}$/.test(run) && apiId && guid.test(apiId));
assert(operator && guid.test(operator));
const az = (...args: string[]) => {
    try {
        return JSON.parse(
            execFileSync('az', [...args, '-o', 'json'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 30000
            })
        );
    } catch {
        throw Error('Azure CLI could not complete the requested operation. Check account and consent.');
    }
};
function account() {
    const a = az('account', 'show');
    assert(a.id === sub && a.environmentName === 'AzureCloud' && a.user.type === 'user' && guid.test(a.tenantId));
    assert.equal(az('ad', 'signed-in-user', 'show', '--query', 'id'), operator);
    return a.tenantId as string;
}
export const developer = { tenantId: account(), objectId: operator };
const credential = az(
    'account',
    'get-access-token',
    '--subscription',
    sub,
    '--scope',
    'api://' + apiId + '/Sandbox.Use'
);
assert(
    credential.tenant === developer.tenantId &&
        credential.subscription === sub &&
        credential.tokenType === 'Bearer' &&
        credential.expires_on * 1000 > Date.now() + 60000
);
assert.equal(account(), developer.tenantId);
export async function call(path: string, method: string, expected: number[], verifier?: string) {
    assert(!verifier || /^[a-f0-9]{64}$/.test(verifier));
    const url = 'https://ahpgw' + run + '.azure-api.net/pilot/sandboxes' + path;
    const response = await fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(34000),
        headers: {
            Authorization: 'Bearer ' + credential.accessToken,
            ...(verifier && { 'X-Host-Verifier': verifier })
        }
    });
    const text = await response.text();
    if (!expected.includes(response.status))
        throw Error('Pilot ' + method + ' ' + path + ' returned ' + response.status);
    return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
