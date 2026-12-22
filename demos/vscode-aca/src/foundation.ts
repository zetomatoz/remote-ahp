import { setTimeout as sleep } from 'node:timers/promises';
import type { Foundry, Provisioner, Route } from '@remote-ahp/aca-provisioning';
import { DemoError, names, privateRoute, region, requireThat,
    type Azure, type GroupProperties, type RecordData } from './azure.js';

interface Identity { id: string; principalId: string; tags: { acaTaskDemo: string } }
interface Account {
    id: string;
    properties: { disableLocalAuth: boolean; publicNetworkAccess: string };
    tags: { acaTaskDemo: string };
}
interface Resource { type: string; name: string }

const groupType = 'Microsoft.App/sandboxGroups';
const accountType = 'Microsoft.CognitiveServices/accounts';
const identityType = 'Microsoft.ManagedIdentity/userAssignedIdentities';
const groupVersion = '2026-07-01';
const ownerRole = 'c24cf47c-5077-412d-a19c-45202126392c';

// Only the demo operator is allowed to create a disposable group or assign roles.
export function foundation(record: RecordData, az: Azure, delay = (ms: number) => sleep(ms)) {
    const { group, model } = names(record);
    const { subscriptionId, resourceGroup: rg, sandboxGroup: name } = group;
    const scope = `/subscriptions/${subscriptionId}/resourceGroups/${rg}/providers/`;
    const groupId = scope + groupType + '/' + name;
    const accountId = scope + accountType + '/' + model;
    const scoped: Azure = (...args) => az(...args, '--subscription', subscriptionId);
    const accountArgs = ['cognitiveservices', 'account', 'show', '-g', rg, '-n', model];
    const readGroup = () => scoped<{ location: string; properties: GroupProperties }>(
        'resource', 'show', '--ids', groupId, '--api-version', groupVersion);
    const identity = () => scoped<Identity>('identity', 'show', '-g', rg, '-n', model);

    async function exists() {
        const present = await scoped<boolean>('group', 'exists', '-n', rg);
        requireThat(typeof present === 'boolean', 'Could not verify resource group existence.');
        return present;
    }

    async function waitForAccount(attempts: number) {
        for (let i = 0; i < attempts; i++) {
            const state = await scoped<string>(...accountArgs, '--query', 'properties.provisioningState');
            if (['Succeeded', 'Failed', 'Canceled'].includes(state)) return state;
            await delay(5000);
        }
        return 'Pending';
    }

    async function provision(operator: string) {
        requireThat(!record.private, 'Cannot change an existing foundation.');
        console.log('Creating the disposable resource group and sandbox group.');
        await scoped('group', 'create', '-n', rg, '-l', region, '--tags', 'remoteAhpDemo=' + record.owner);
        await scoped('identity', 'create', '-g', rg, '-n', model, '--tags', 'acaTaskDemo=' + model);
        const managed = await identity();
        await scoped('rest', '-m', 'put', '-u', `https://management.azure.com${groupId}?api-version=${groupVersion}`,
            '--body', JSON.stringify({ location: region, properties: {},
                identity: { type: 'UserAssigned', userAssignedIdentities: { [managed.id]: {} } } }));
        for (let i = 0; ; i++) {
            const state = (await readGroup()).properties.provisioningState;
            if (state === 'Succeeded') break;
            requireThat(i < 120 && state !== 'Failed' && state !== 'Canceled', 'Sandbox group creation failed.');
            await delay(5000);
        }
        await scoped('role', 'assignment', 'create', '--assignee-object-id', operator, '--assignee-principal-type',
            'User', '--role', ownerRole, '--scope', groupId);

        console.log('Provisioning Foundry and deploying gpt-5-nano.');
        await scoped('rest', '-m', 'put', '-u', `https://management.azure.com${accountId}?api-version=2025-06-01`,
            '--body', JSON.stringify({ location: region, kind: 'AIServices', sku: { name: 'S0' },
                tags: { acaTaskDemo: model }, identity: { type: 'SystemAssigned' },
                properties: { customSubDomainName: model, allowProjectManagement: true,
                    disableLocalAuth: true, publicNetworkAccess: 'Enabled' } }));
        requireThat(await waitForAccount(300) === 'Succeeded', 'Foundry provisioning failed or timed out.');
        await scoped('role', 'assignment', 'create', '--assignee-object-id', managed.principalId,
            '--assignee-principal-type', 'ServicePrincipal', '--role', 'Cognitive Services OpenAI User', '--scope', accountId);
        const deployment = await scoped<{ properties: { provisioningState: string } }>(
            'cognitiveservices', 'account', 'deployment', 'create', '-g', rg, '-n', model,
            '--deployment-name', 'gpt-5-nano', '--model-name', 'gpt-5-nano', '--model-version', '2025-08-07',
            '--model-format', 'OpenAI', '--sku-name', 'GlobalStandard', '--sku-capacity', '60');
        requireThat(deployment.properties.provisioningState === 'Succeeded', 'Model deployment failed.');
    }

    async function preflight(): Promise<{ route: Route; foundry: Foundry }> {
        const resource = await readGroup();
        const props = resource.properties;
        const account = await scoped<Account>(...accountArgs);
        const managed = await identity();
        requireThat(resource.location === region && account.id.toLowerCase() === accountId.toLowerCase() &&
            account.properties.publicNetworkAccess === (record.private ? 'Disabled' : 'Enabled') &&
            account.properties.disableLocalAuth === true && managed.tags.acaTaskDemo === model &&
            account.tags.acaTaskDemo === model, 'Unexpected sandbox, Foundry or managed identity configuration.');
        const foundry = { account: model, identityResourceId: managed.id };
        if (record.private) {
            const { route, privateIp } = await privateRoute(scoped, record.private, props, account.id);
            return { route, foundry: { ...foundry, privateIp } };
        }
        requireThat(props.environmentId == null && props.defaultDomain == null &&
            (props.publicNetworkAccess ?? 'Enabled') === 'Enabled', 'Expected an unlinked sandbox group.');
        return { route: { network: 'public' }, foundry };
    }

    async function inventory() {
        const tag = await scoped<string>('group', 'show', '-n', rg, '--query', 'tags.remoteAhpDemo');
        requireThat(tag === record.owner, 'Resource group ownership mismatch. Refusing cleanup.');
        const resources = await scoped<Resource[]>('resource', 'list', '-g', rg);
        const allowed = new Map([[groupType, name], [accountType, model], [identityType, model]]);
        requireThat(resources.every(item => allowed.has(item.type) && allowed.get(item.type) === item.name),
            'Unexpected resources in the demo group. Refusing cleanup.');
        return new Set(resources.map(item => item.type));
    }

    // Access to a new group can take a minute to propagate. Retry only reads with the same identity.
    async function verifyEmpty(api: Provisioner, signal?: AbortSignal) {
        for (let i = 0; ; i++) {
            let empty;
            try { empty = await api.isEmpty(signal); }
            catch {
                if (i === 12 || signal?.aborted) throw new DemoError('Could not verify sandbox inventory.');
                await delay(5000);
                continue;
            }
            requireThat(empty, 'Sandboxes remain in the group. Refusing changes.');
            return;
        }
    }

    async function remove(api: Provisioner, removeSandbox: () => Promise<void>) {
        if (record.private) return removeSandbox();
        if (!await exists()) return;
        const owned = await inventory();
        if (owned.has(groupType)) await removeSandbox();
        if (owned.has(accountType)) await waitForAccount(30);
        if (owned.has(groupType)) await verifyEmpty(api);
        const final = await inventory();
        requireThat([...final].every(type => owned.has(type)), 'Resource group inventory changed. Refusing cleanup.');
        await scoped('group', 'delete', '-n', rg, '--yes');
        requireThat(!await exists(), 'Azure has not confirmed resource group deletion.');
    }

    return { exists, provision, preflight, verifyEmpty, remove };
}
