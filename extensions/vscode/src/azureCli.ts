import { execFile } from '@azure/core-process';
import { ingressScope, type TokenProvider } from '@remote-ahp/core';
import { guid, type AzureCliIdentity } from './authentication';

// Direct Mode has a fixed resource list. Only the Enterprise adapter can request
// the separate Sandbox.Use permission for a machine-configured API.
const azureDevOpsResource = '499b84ac-1321-427f-aa17-267ca6975798';
export const azureDevOpsScope = azureDevOpsResource + '/.default';
const resources = new Map([
    [azureDevOpsScope, azureDevOpsResource],
    [ingressScope, 'https://auth.adcproxy.io'],
    ['https://graph.microsoft.com/User.Read', 'https://graph.microsoft.com/'],
    ['https://management.azure.com/.default', 'https://management.azure.com/'],
    ['https://management.azuredevcompute.io/.default', 'https://management.azuredevcompute.io']
]);

export const cliHelp = 'Check that Azure CLI is on PATH, then use az login and az account set to select the original user, tenant and subscription.';

async function az(args: string[], signal: AbortSignal) {
    signal.throwIfAborted();
    try {
        // Resolve az (including az.cmd) outside the workspace. No shell command
        // strings, interactive login, token arguments or error output forwarding.
        const { stdout } = await execFile('az', ['account', ...args, '--only-show-errors', '--output', 'json'], {
            cwd: process.platform === 'win32' ? process.env.SystemRoot || 'C:\\Windows' : '/bin',
            allowWindowsBatchFiles: true, encoding: 'utf8', windowsHide: true,
            signal, timeout: 15_000, maxBuffer: 128 * 1024
        });
        signal.throwIfAborted();
        return JSON.parse(stdout) as Record<string, unknown>;
    } catch {
        signal.throwIfAborted();
        throw Error(cliHelp);
    }
}

function id(value: unknown) {
    if (typeof value !== 'string' || !guid.test(value)) throw Error(cliHelp);
    return value.toLowerCase();
}

export async function cliAccount(signal: AbortSignal, expected?: AzureCliIdentity): Promise<AzureCliIdentity> {
    const account = await az(['show'], signal);
    const user = account?.user as { type?: unknown; name?: unknown } | undefined;
    if (account?.environmentName !== 'AzureCloud' || account.state !== 'Enabled' || user?.type !== 'user' ||
        typeof user.name !== 'string' || !user.name || /[\s\x00-\x1f]/.test(user.name)) throw Error(cliHelp);
    const identity: AzureCliIdentity = {
        provider: 'azureCli', tenant: id(account.tenantId), subscriptionId: id(account.id), user: user.name.toLowerCase()
    };
    if (expected && (identity.user !== expected.user || identity.tenant !== expected.tenant ||
        identity.subscriptionId !== expected.subscriptionId)) throw Error(cliHelp);
    return identity;
}

export async function cliToken(identity: AzureCliIdentity, scope: string, signal: AbortSignal) {
    const resource = resources.get(scope);
    if (!resource) throw Error('Unexpected Azure resource.');
    return acquire(identity, '--resource', resource, signal);
}

export function enterpriseScope(apiId: string) {
    return 'api://' + id(apiId) + '/Sandbox.Use';
}

export async function cliEnterpriseToken(identity: AzureCliIdentity, apiId: string, signal: AbortSignal) {
    return acquire(identity, '--scope', enterpriseScope(apiId), signal);
}

async function acquire(identity: AzureCliIdentity, flag: '--scope' | '--resource', value: string, signal: AbortSignal) {
    const account = await cliAccount(signal, identity);
    const result = await az(['get-access-token', '--subscription', account.subscriptionId, flag, value], signal);
    const expiry = result?.expires_on;
    const expiresOnTimestamp = typeof expiry === 'number' || typeof expiry === 'string' ? Number(expiry) * 1000 : NaN;
    if (result?.tokenType !== 'Bearer' || id(result.tenant) !== account.tenant ||
        id(result.subscription) !== account.subscriptionId || typeof result.accessToken !== 'string' ||
        !result.accessToken || /\s/.test(result.accessToken) || !Number.isSafeInteger(expiresOnTimestamp) ||
        expiresOnTimestamp <= Date.now() + 30_000) throw Error(cliHelp);
    // The CLI default account is mutable across terminals, including during issuance.
    await cliAccount(signal, account);
    return { token: result.accessToken, expiresOnTimestamp };
}

// Check the account before reading the host key. Each upstream socket then
// gets its own token request. Closing one socket must not stop its siblings.
export async function azureCli(identity: AzureCliIdentity, signal: AbortSignal, onFailure: () => void): Promise<TokenProvider> {
    async function checked<T>(request: AbortSignal, action: (combined: AbortSignal) => Promise<T>) {
        const combined = AbortSignal.any([signal, request]);
        try { return await action(combined); }
        catch {
            if (!combined.aborted) onFailure();
            throw Error('Azure CLI sign-in failed.');
        }
    }
    await checked(signal, current => cliAccount(current, identity));
    return request => checked(request, async current => (await cliToken(identity, ingressScope, current)).token);
}
