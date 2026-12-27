import type vscode = require('vscode');

// Read only trusted user settings. A partial or malformed configuration still
// counts as present. It must be corrected, never used to offer a downgrade.
const sections = ['managed', 'enterprise'];
const keys = ['endpoint', 'applicationId', 'tenantId'];
export function read(config: vscode.WorkspaceConfiguration, section: string, key: string) {
    const value = config.inspect<unknown>('sandboxes.' + section + '.' + key)?.globalValue;
    return typeof value === 'string' ? value.trim() || undefined : value;
}

export function azureGateway(config: vscode.WorkspaceConfiguration) {
    // Take one complete set. Never combine one gateway's URL with another
    // gateway's audience or discard a previously pinned tenant.
    const candidates = sections.map(section => keys.map(key => read(config, section, key)))
        .filter(values => values.some(value => value !== undefined));
    const [current, previous] = candidates;
    if (!current || previous?.some((value, index) => value !== current[index])) throw Error();
    const [endpoint, applicationId, tenantId = ''] = current;
    if (typeof endpoint !== 'string' || typeof applicationId !== 'string' || typeof tenantId !== 'string') throw Error();
    return { endpoint, applicationId, tenantId };
}

export function hasGatewaySettings(config: vscode.WorkspaceConfiguration) {
    return sections.some(section => keys.some(key => read(config, section, key) !== undefined));
}
