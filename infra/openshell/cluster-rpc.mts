// Minimal client for the stock OpenShell v0.1.15 workspace and sandbox RPCs.
// Mutual TLS identifies the provisioner or one non-admin connector.
import { Client, credentials, type ClientDuplexStream } from '@grpc/grpc-js';
import { wire } from './native/wire.mts';
import { readFileSync } from 'node:fs';
import { uuid } from './identity.mts';

export const path = '/openshell.v1.OpenShell/';
// Keep all request and response schemas together. Callers select a known RPC,
// never a path, message type or retry policy supplied by a workspace.
const methods = {
    GetCurrentUser: ['Empty', 'Caller'],
    GetWorkspace: ['Lookup', 'WorkspaceResult'],
    CreateWorkspace: ['WorkspaceCreate', 'WorkspaceResult'],
    ListWorkspaceMembers: ['MemberList', 'Members'],
    AddWorkspaceMember: ['MemberRequest', 'Empty'],
    ListSandboxes: ['ListRequest', 'Inventory'],
    GetSandbox: ['Lookup', 'SandboxResult'],
    CreateSandbox: ['Create', 'SandboxResult'],
    GetSandboxConfig: ['ConfigRequest', 'Config'],
    GetProviderProfile: ['ProfileLookup', 'Item'],
    LintProviderProfiles: ['Lint', 'LintResult'],
    ImportProviderProfiles: ['ImportProfiles', 'Imported'],
    CreateProvider: ['CreateProvider', 'ProviderResult'],
    GetProvider: ['Lookup', 'ProviderResult'],
    GetSandboxProviderStatus: ['StatusLookup', 'StatusResult'],
    UpdateProvider: ['Update', 'ProviderResult']
} as const;

export type Method = keyof typeof methods;
export function calls(grpc: Client) {
    return (method: Method, data: object) => {
        const [input, output] = methods[method];
        return new Promise<Record<string, any>>((resolve, reject) =>
            grpc.makeUnaryRequest(path + method, wire(input).encode, wire(output).decode, data,
                { deadline: Date.now() + (method === 'CreateSandbox' ? 60000 : 12000) }, (err, result) => {
                    if (err || !result) return reject(Object.assign(Error('OpenShell RPC unavailable'), { code: err?.code }));
                    resolve(result);
                }));
    };
}
export type Api = { unary: ReturnType<typeof calls> };

const frame = wire('Frame');
type Stream = ClientDuplexStream<{ data?: Buffer; init?: object }, { data?: Buffer }>;
export function platformClient(tenant: string) {
    const { PLATFORM_PRINCIPAL: principal, AZURE_TENANT_ID: expected } = process.env;
    if (!principal || tenant !== expected || !uuid.test(tenant) || !uuid.test(principal) ||
        principal === tenant || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Invalid platform identity');
    const channel = credentials.createSsl(readFileSync('/etc/ahp/gateway-ca.crt'),
        readFileSync('/platform/tls.key'), readFileSync('/platform/tls.crt'));
    const grpc = new Client('openshell.remote-ahp-system.svc.cluster.local:8080', channel, {
        'grpc.enable_retries': 0, 'grpc.max_receive_message_length': 4194304
    });

    const unary = calls(grpc);
    async function identity(role: 'remote-ahp-user' | 'remote-ahp-admin' = 'remote-ahp-user') {
        const who = await unary('GetCurrentUser', {});
        if (who.identityProvider !== 'mtls' || who.subject !== principal ||
            who.roles?.length !== 1 || who.roles[0] !== role) throw Error('Unexpected platform role');
    }
    function forward(workspace: string, sandbox: string) {
        const call: Stream = grpc.makeBidiStreamRequest(path + 'ForwardTcp', frame.encode, frame.decode);
        call.on('error', () => { });
        call.write({ init: { sandbox, workspace, tcp: { host: '127.0.0.1', port: 8080 } } });
        return call;
    }
    return { identity, unary, forward, grpc };
}
