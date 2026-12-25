import { strict as assert } from 'node:assert';
export const path = '/synthetic/team/_git/pilot';
export function fixturePolicy(id: string, tag: string, write: boolean, delegated = false) {
    assert(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) && /^[a-f0-9]{12}$/.test(tag));
    const host = delegated ? 'ahpgw' + tag + '.azure-api.net' : id + '--8080.eastus2.adcproxy.io';
    const secretId = 'git-' + tag + '-' + id.slice(0, 8);
    const secretKey = 'git';
    return {
        defaultAction: 'Deny',
        trafficInspection: 'Full',
        rules: ['info/refs', 'git-upload-pack', ...(write ? ['git-receive-pack'] : [])].map((op) => ({
            name: 'fixture-' + op.replace('/', '-'),
            match: {
                scheme: 'https',
                host,
                path: (delegated ? '/fixture' : '') + path + '/' + op,
                methods: [op === 'info/refs' ? 'GET' : 'POST'],
                normalizePath: true
            },
            action: {
                type: 'Transform',
                headers: [
                    delegated
                        ? {
                              operation: 'Set',
                              name: 'Authorization',
                              valueRef: {
                                  secretRef: {
                                      secretId: userSecret(tag, id),
                                      secretKey: 'user',
                                      format: 'Bearer {value}'
                                  }
                              }
                          }
                        : { operation: 'Remove', name: 'Authorization' },
                    { operation: 'Remove', name: 'Cookie' },
                    {
                        operation: 'Set',
                        name: 'x-pilot-git',
                        valueRef: { secretRef: { secretId, secretKey, format: '{value}' } }
                    }
                ]
            }
        }))
    };
}
export function userSecret(tag: string, id: string) {
    assert(/^[a-f0-9]{12}$/.test(tag) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id));
    return 'gituser-' + tag + '-' + id.slice(0, 8);
}
