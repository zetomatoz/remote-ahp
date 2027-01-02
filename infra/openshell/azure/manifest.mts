// Render only public configuration here. The installer streams the Secrets
// separately, then creates the LoadBalancer last after private readiness.
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { runtimePath, uuid, type Access } from '../identity.mts';
import { template } from '../first-use.mts';
import { validate, type Fleet } from '../fleet.mts';
import { checkPlan } from '../fleet-renewal.mts';
import { directPod } from '../slot-access.mts';
import { checkSlots, connector, fleet, system, workloads } from './auth.mts';
import { edge } from './edge.mts';

export type Config = Access & {
    image: string; foundry: string; inferenceClient: string; keys: string[]; deployment?: string;
};

export const nodeDigest = 'sha256:6d0f2491e51b4048eed896495be5b492622e469ccfd8f232ca01304ad639c40c';
const node = 'docker.io/library/node@' + nodeDigest;
const tokenDir = '/var/run/secrets/azure/tokens';
const tcp = (port: number) => ({ port, protocol: 'TCP' });
const v1 = (kind: string, namespace: string, name: string) => ({ apiVersion: 'v1', kind, metadata: { namespace, name } });
const mount = (name: string, mountPath: string) => ({ name, mountPath, readOnly: true });
const pods = (namespace: string, matchLabels: object) => ({
    namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': namespace } }, podSelector: { matchLabels }
});
const gateway = { 'app.kubernetes.io/name': 'openshell', 'app.kubernetes.io/instance': 'openshell' };
const api = { name: 'api', projected: { defaultMode: 0o440, sources: [
    { serviceAccountToken: { expirationSeconds: 3600, path: 'token' } },
    { configMap: { name: 'kube-root-ca.crt', items: [{ key: 'ca.crt', path: 'ca.crt' }] } }
] } };
const identity = { name: 'entra', projected: { defaultMode: 0o440, sources: [
    { serviceAccountToken: { audience: 'api://AzureADTokenExchange', expirationSeconds: 3600, path: 'azure-identity-token' } }
] } };

export function initial(tenant: string, keys: string[]) {
    checkSlots(keys);
    if (!uuid.test(tenant)) throw Error('Invalid tenant');
    return [
        ...[system, 'ahp-edge', fleet, ...keys.map(connector)].map(name => ({
            apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'pod-security.kubernetes.io/enforce': 'restricted' } }
        })),
        v1('ConfigMap', fleet, 'claims'),
        ...keys.map(k => ({ ...v1('ConfigMap', connector(k), 'binding'),
            data: { phase: 'free', tenant, workspace: 'ahp-' + k, name: 'personal' } }))
    ];
}

function bundle(file: string) {
    return buildSync({
        entryPoints: [join(import.meta.dirname, '..', file)], platform: 'node', format: 'cjs', target: 'node24',
        bundle: true, minify: true, write: false, define: { 'import.meta.main': 'false', 'import.meta.url': 'undefined',
            'process.env.WS_NO_BUFFER_UTIL': '"true"', 'process.env.WS_NO_UTF_8_VALIDATE': '"true"' }
    }).outputFiles[0].text;
}

// Restrict each permission to one object. No listing, logs, pod writes or exec.
function grant(namespace: string, name: string, kind: 'configmaps' | 'pods', resource: string,
    patch: boolean, accounts: [string, string][]) {
    const apiGroup = 'rbac.authorization.k8s.io', apiVersion = apiGroup + '/v1', metadata = { namespace, name };
    return [
        { apiVersion, kind: 'Role', metadata, rules: [{ apiGroups: [''], resources: [kind],
            resourceNames: [resource], verbs: patch ? ['get', 'patch'] : ['get'] }] },
        { apiVersion, kind: 'RoleBinding', metadata, roleRef: { apiGroup, kind: 'Role', name },
            subjects: accounts.map(([namespace, name]) => ({ kind: 'ServiceAccount', namespace, name })) }
    ];
}

function service(namespace: string, name: 'provisioner' | 'gateway' | 'intake', data: Record<string, string>,
    tenant: string, principal?: string) {
    if (Object.values(data).reduce((n, value) => n + Buffer.byteLength(value), 0) > 1024 * 1024)
        throw Error('Service exceeds the ConfigMap limit');
    const digest = createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 20);
    const cm = { ...v1('ConfigMap', namespace, 'fleet-' + digest), immutable: true, data };
    const admin = name === 'provisioner', metadata = { namespace, name }, matchLabels = { app: name };
    const ports = [tcp(8443)];
    const env: Record<string, string> = {};
    if (principal) Object.assign(env, { PLATFORM_PRINCIPAL: principal, AZURE_TENANT_ID: tenant });
    if (admin) env.AZURE_FEDERATED_TOKEN_FILE = tokenDir + '/azure-identity-token';
    const volumes: object[] = [{ name: 'code', configMap: { name: cm.metadata.name } }, api];
    const volumeMounts = [mount('code', '/etc/ahp'), mount('api', '/api')];
    if (admin) {
        volumes.push(identity);
        volumeMounts.push(mount('entra', tokenDir));
    }
    if (principal) {
        volumes.push({ name: 'platform', secret: { secretName: 'platform', defaultMode: 0o440 } });
        volumeMounts.push(mount('platform', '/platform'));
    }
    if (!admin) {
        volumes.push({ name: 'tls', secret: { secretName: 'server', defaultMode: 0o440 } });
        volumeMounts.push(mount('tls', '/tls'));
    }
    const ingress = admin ? [] : [{ ports, from: [pods('ahp-edge', { app: 'ahp-access' })] }];
    const egress = [
        { to: [pods('kube-system', { 'k8s-app': 'kube-dns' })], ports: [tcp(53), { protocol: 'UDP', port: 53 }] },
        // The API address matches serviceCidr in cluster.bicep. Public HTTPS
        // is needed for Microsoft sign-in, discovery and workload federation.
        { to: [{ ipBlock: { cidr: '10.96.0.1/32' } }, { ipBlock: { cidr: '0.0.0.0/0', except: [
            '10.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '168.63.129.16/32'
        ] } }], ports: [tcp(443)] },
        ...(principal ? [{ to: [pods(system, gateway)], ports: [tcp(8080)] }] : [])
    ];
    return [
        { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata,
            spec: { podSelector: { matchLabels }, policyTypes: ['Ingress', 'Egress'], ingress, egress } },
        { ...v1('ServiceAccount', namespace, name), automountServiceAccountToken: false }, cm,
        ...admin ? [] : [{ ...v1('Service', namespace, name), spec: { type: 'ClusterIP', selector: matchLabels, ports } }],
        { apiVersion: 'apps/v1', kind: 'Deployment', metadata, spec: {
            replicas: 1, strategy: { type: 'Recreate' }, selector: { matchLabels },
            template: { metadata: { labels: matchLabels }, spec: {
                serviceAccountName: name, automountServiceAccountToken: false, enableServiceLinks: false,
                nodeSelector: { agentpool: 'system' }, volumes, securityContext: { runAsUser: 1000, runAsGroup: 1000,
                    runAsNonRoot: true, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
                containers: [{
                    name, image: node, command: ['node', '/etc/ahp/gateway.cjs'], volumeMounts,
                    env: Object.entries(env).map(([name, value]) => ({ name, value })),
                    securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
                    resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { cpu: '750m', memory: '512Mi' } },
                    ...admin ? {} : { readinessProbe: { tcpSocket: { port: 8443 }, periodSeconds: 4 } }
                }]
            } }
        } }
    ];
}

export function services(config: Config, dir: string, claimsUid: string, journals: string[]) {
    const { tenant, apiId, clientId, host, keys, image, foundry, inferenceClient, deployment } = config;
    checkSlots(keys);
    const principals: Record<string, string> = JSON.parse(readFileSync(join(dir, 'principals.json'), 'utf8'));
    const ca = readFileSync(join(dir, 'gateway-ca.crt'), 'utf8');
    if (!uuid.test(principals.admin) || journals.length !== keys.length || ca.includes('PRIVATE') ||
        !new X509Certificate(ca).ca) throw Error('Invalid platform configuration');
    const developer = { tenant, apiId, clientId, host };
    const settings: Fleet = { ...developer, claimsUid, capacity: keys.map((key, i) => ({
        key, principal: principals[key], journalUid: journals[i]
    })) };
    validate(settings);
    const plan = { clientId: inferenceClient, account: foundry, binary: runtimePath, slots: keys.map(key => ({ key, image })) };
    checkPlan(plan, settings, [principals.admin]);
    const shared = { 'fleet.json': JSON.stringify(settings) };
    const admin: [string, string] = [fleet, 'provisioner'];
    const items: object[] = [
        ...grant(fleet, 'claims-reader', 'configmaps', 'claims', false, [admin]),
        ...grant(fleet, 'claims-writer', 'configmaps', 'claims', true, [[fleet, 'intake']])
    ];
    const worker = bundle('slot.mts');
    for (const { key, principal, journalUid } of settings.capacity) {
        const ns = connector(key);
        const slot = { ...developer, image, foundry, binary: runtimePath, deployment,
            workspace: 'ahp-' + key, name: 'personal', journalUid, workspaceId: '', ownerId: '' };
        template(slot);
        const subjects: [string, string][] = [admin, [ns, 'gateway']];
        items.push(...grant(ns, 'binding', 'configmaps', 'binding', true, subjects),
            ...grant(workloads, 'slot-' + key, 'pods', directPod(slot.workspace, slot.name), false, subjects),
            ...service(ns, 'gateway', { 'gateway-ca.crt': ca, 'gateway.cjs': worker, 'slot.json': JSON.stringify(slot) },
                tenant, principal));
    }
    items.push(...service(fleet, 'intake', { ...shared, 'gateway.cjs': bundle('fleet-intake.mts') }, tenant),
        ...service(fleet, 'provisioner', { ...shared, 'gateway-ca.crt': ca, 'renewal.json': JSON.stringify(plan),
            'gateway.cjs': bundle('fleet-admin.mts') }, tenant, principals.admin));
    return items;
}

export function publicEdge(config: Config, dir: string) {
    checkSlots(config.keys);
    const cert = (file: string) => readFileSync(join(dir, file + '.crt'), 'utf8');
    return edge(config.host, cert('intake'), config.keys.map(key => ({ key, cert: cert('gateway-' + key) })));
}
