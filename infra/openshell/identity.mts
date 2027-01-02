// Values supplied by the operator. No sandbox can select the identity or destination.
export const uuid = /^(?!00000000-0000-0000-0000-000000000000$)[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const accountName = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
export const gatewayHost = /^[a-z][a-z0-9-]{0,61}[a-z0-9]\.[a-z][a-z0-9]{1,30}\.cloudapp\.azure\.com$/;
export const defaultDeployment = 'gpt-5-nano';
export const provider = 'shared-foundry';
export const key = 'COPILOT_PROVIDER_API_KEY';
export const runtime = 'kata-clh-runtime-rs-ahp';
export const runtimePath = '/opt/remote-ahp/server/node_modules/@microsoft/copilot-sdk-linux-x64/prebuilds/linux-x64/copilot-runtime';
export const directImage = /^[a-z0-9]+\.azurecr\.io\/remote-ahp@sha256:[a-f0-9]{64}$/;

export type Access = { tenant: string; clientId: string; apiId: string; host: string };

export function validateAccess(config: Access) {
    const ids = [config.tenant, config.clientId, config.apiId];
    if (!ids.every(id => typeof id === 'string' && uuid.test(id)) || new Set(ids).size !== ids.length ||
        !gatewayHost.test(config.host))
        throw Error('Invalid developer access settings');
}

export function validateDeployment(deployment: string) {
    if (typeof deployment !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9])?$/.test(deployment) ||
        deployment.includes('..')) throw Error('Invalid model deployment');
}
