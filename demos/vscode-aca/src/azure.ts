import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { promisify } from 'node:util';
import type { AzureCliCredentialOptions } from '@azure/identity';
import type { Group, Route } from '@remote-ahp/aca-provisioning';

export class DemoError extends Error {}

export function requireThat(condition: unknown, message: string): asserts condition {
    if (!condition) throw new DemoError(message);
}

export const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const region = 'eastus2';
export type Azure = <T>(...args: string[]) => Promise<T>;

// az account get-access-token accepts only one selector. The subscription selects its tenant.
export function managementOptions(group: Group): AzureCliCredentialOptions {
    return { subscription: group.subscriptionId };
}

type Execute = (command: string, args: string[], options: {
    signal?: AbortSignal; timeout: number; encoding: 'utf8'; maxBuffer: number
}) => Promise<{ stdout: string }>;

export function azureCli(signal?: AbortSignal, execute: Execute = promisify(execFile)): Azure {
    return async (...args) => {
        try {
            const { stdout } = await execute('az', [...args, '--only-show-errors', '-o', 'json'], {
                signal, timeout: 900_000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024
            });
            return stdout.trim() ? JSON.parse(stdout) : undefined;
        } catch {
            // Do not rethrow CLI errors. They contain commands, resource IDs and server details.
            throw new DemoError('Azure management command failed. Check access and the last provisioning phase.');
        }
    };
}

export async function account(az: Azure) {
    const current = await az<{ id: string; tenantId: string; state: string; environmentName: string }>('account', 'show');
    requireThat(current.environmentName === 'AzureCloud' && current.state === 'Enabled' &&
        guid.test(current.id) && guid.test(current.tenantId), 'Select an enabled public Azure subscription.');
    return current;
}

export interface PrivateNames { rg: string; group: string; account: string }
export interface RecordData { owner: string; subscription: string; private?: PrivateNames }

export function names(record: RecordData) {
    requireThat(/^[a-f0-9]{32}$/.test(record.owner) && guid.test(record.subscription), 'Invalid demo record.');
    const suffix = record.owner.slice(0, 12);
    const privateNames = record.private;
    if (privateNames !== undefined) {
        requireThat(privateNames && typeof privateNames.rg === 'string' && typeof privateNames.account === 'string' &&
            /^[a-z0-9_.-]{1,90}$/i.test(privateNames.rg) &&
            /^acawss-sg-[a-z0-9]{13}$/.test(privateNames.group) && /^[a-z][a-z0-9]{2,40}$/.test(privateNames.account),
            'Invalid private foundation names. Check RG, GROUP and FOUNDRY.');
    }
    const group: Group = {
        subscriptionId: record.subscription,
        labelKey: 'demo', // Preserve the selector used by existing recovery records.
        resourceGroup: privateNames?.rg ?? 'rg-ahp-public-' + suffix,
        sandboxGroup: privateNames?.group ?? 'ahp-public-' + suffix
    };
    return { group, model: privateNames?.account ?? 'ahppublic' + suffix };
}

export interface GroupProperties {
    publicNetworkAccess?: string;
    environmentId?: string;
    defaultDomain?: string;
    provisioningState?: string;
}

type Endpoint = {
    privateLinkServiceConnections: {
        privateLinkServiceId: string;
        privateLinkServiceConnectionState: { status: string };
    }[];
    networkInterfaces: { id: string }[];
};
type Nic = {
    ipConfigurations: {
        privateIPAddress: string;
        privateLinkConnectionProperties?: { fqdns?: string[] };
    }[];
};

export async function privateRoute(az: Azure, names: PrivateNames, props: GroupProperties, foundryId: string) {
    const { group, rg, account } = names;
    const env = props.environmentId;
    const domain = props.defaultDomain;
    requireThat(props.publicNetworkAccess === 'Disabled' && env && domain && domain.endsWith('.eastus2.azurecontainerapps.io'),
        'Expected private ingress.');
    for (const name of ['acawss-network', 'acawss-sandbox']) {
        const deployment = await az<{ properties: { outputs: Record<string, { value: string }> } }>(
            'deployment', 'group', 'show', '-g', rg, '-n', name);
        const outputs = deployment.properties.outputs;
        requireThat(outputs.sandboxGroup.value === group &&
            (name !== 'acawss-network' || outputs.environmentId.value.toLowerCase() === env.toLowerCase()),
            'Unexpected private sandbox group or environment.');
    }
    const environment = await az<{ properties: { publicNetworkAccess: string; environmentMode: string } }>(
        'resource', 'show', '--ids', env, '--api-version', '2026-07-01');
    requireThat(environment.properties.publicNetworkAccess === 'Disabled' && environment.properties.environmentMode === 'Express',
        'Expected a private Express environment.');

    async function address(name: string, expected: string, fqdn?: string) {
        const pe = await az<Endpoint>('network', 'private-endpoint', 'show', '-g', rg, '-n', name);
        requireThat(pe.networkInterfaces.length === 1 && pe.privateLinkServiceConnections.some(link =>
            link.privateLinkServiceConnectionState.status === 'Approved' &&
            link.privateLinkServiceId.toLowerCase() === expected.toLowerCase()), 'Unexpected private link.');
        const nic = await az<Nic>('network', 'nic', 'show', '--ids', pe.networkInterfaces[0].id);
        const matches = nic.ipConfigurations.filter(ip => !fqdn ||
            ip.privateLinkConnectionProperties?.fqdns?.includes(fqdn));
        const ip = matches[0]?.privateIPAddress;
        requireThat(matches.length === 1 && isIPv4(ip) && ip.startsWith('10.203.'), 'Unexpected private address.');
        return ip;
    }

    const route: Route = { network: 'private', domain, vnetConnection: account, ip: await address('acawss-pe', env) };
    return { route, privateIp: await address(account, foundryId, account + '.services.ai.azure.com') };
}
