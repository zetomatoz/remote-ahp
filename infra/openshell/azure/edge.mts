// Offline renderer for the fresh AKS fleet. Create the HTTPS Service last.
// The edge has no workspace credentials or service account token.
import { createHash, X509Certificate } from 'node:crypto';
import { gatewayHost } from '../identity.mts';
import { checkSlots, connectorName as worker, intakeName as intake, connector, fleet } from './auth.mts';

const image = 'docker.io/library/caddy@sha256:fc9cbc100585871d18d4e451cca7021785c90a7006087427ae5ceb3e4efe6424';
const namespace = 'ahp-edge';
const labels = { app: 'ahp-access' };
const metadata = { name: 'gateway', namespace, labels };

function pin(pem: string, name: string) {
    // Trust one self-signed server leaf, never a CA, private key, or a chain.
    const cert = new X509Certificate(pem);
    const now = Date.now();
    if (cert.toString().trim() !== pem.replaceAll('\r\n', '\n').trim() ||
        cert.ca || !cert.verify(cert.publicKey) || cert.issuer !== cert.subject ||
        cert.subjectAltName !== 'DNS:' + name || cert.checkHost(name, { subject: 'never', wildcards: false }) !== name ||
        !cert.keyUsage?.includes('1.3.6.1.5.5.7.3.1') ||
        cert.validFromDate.getTime() > now || cert.validToDate.getTime() < now + 86400000)
        throw Error('Expected a valid, pinned server certificate for ' + name);
    return cert.toString();
}

function caddyfile(host: string, keys: string[]) {
    // TLS uses the internal service DNS name while the intake and worker
    // independently check the public Host, Entra bearer and current owner.
    function upstream(name: string, pin: string, select = false) {
        return `${select ? 'forward_auth' : 'reverse_proxy'} https://${name}:8443 {
                    ${select ? `uri /select
                    header_up -Upgrade
                    header_up -Connection
                    copy_headers X-Ahp-Route` : `header_up -X-Ahp-Route
                    header_down -X-Ahp-Route`}
                    header_up Host ${host}
                    transport http {
                        versions 1.1
                        tls_server_name ${name}
                        tls_trust_pool file /etc/edge/${pin}.crt
                    }
                }`;
    }
    // Keep GET/POST intact on the original request. The selector only ever
    // receives GET /select. Unassigned users cannot open a WebSocket.
    function dispatch(path: 'prepare' | 'ahp') {
        const routes = keys.map(key => `
                @${path}${key} header X-Ahp-Route worker-${key}
                handle @${path}${key} {
                    ${upstream(worker(key), key)}
                }`).join('');
        return `handle @${path} {
            route {
                ${upstream(intake, 'intake', true)}${path === 'prepare' ? `
                @unassigned header X-Ahp-Route unassigned
                handle @unassigned {
                    ${upstream(intake, 'intake')}
                }` : ''}${routes}
                respond 403
            }
        }`;
    }
    return `{
    admin off
    auto_https disable_redirects
    https_port 8443
    servers {
        protocols h1 h2
        timeouts {
            read_header 10s
            idle 60s
        }
        max_header_size 32KB
    }
}
https://${host}:8443 {
    tls {
        issuer acme {
            disable_http_challenge
        }
    }
    @prepare {
        method GET POST
        path /v1/me/sandbox
        header Authorization Bearer*
        not header Upgrade *
    }
    @ahp {
        method GET
        path /ahp
        header Upgrade websocket
        header Authorization Bearer*
    }
    route {
        request_header -X-Ahp-Route
        request_header -Cookie
        ${dispatch('prepare')}
        ${dispatch('ahp')}
        respond 403
    }
}
`;
}

const tcp = (port: number) => ({ protocol: 'TCP', port });
function destination(ns: string, app: string) {
    return { namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': ns } },
        podSelector: { matchLabels: { app } } };
}

export function edge(host: string, intakeCert: string, slots: { key: string; cert: string }[]) {
    // The LB owns the unscoped label. A subscription-scoped public IP requires
    // a separate explicit binding, never infer that binding from an input FQDN.
    if (typeof host !== 'string' || !gatewayHost.test(host)) throw Error('Invalid gateway hostname');
    const label = host.split('.')[0];
    const keys = slots.map(s => s.key);
    checkSlots(keys);
    const data: Record<string, string> = { Caddyfile: caddyfile(host, keys), 'intake.crt': pin(intakeCert, intake) };
    for (const slot of slots) data[slot.key + '.crt'] = pin(slot.cert, worker(slot.key));
    const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const config = { apiVersion: 'v1', kind: 'ConfigMap', immutable: true,
        metadata: { ...metadata, name: 'edge-' + hash.slice(0, 20) }, data };
    const policy = { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata,
        spec: {
            podSelector: { matchLabels: labels }, policyTypes: ['Ingress', 'Egress'],
            ingress: [{ ports: [tcp(8443)] }],
            egress: [
                { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } },
                    podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }],
                ports: [tcp(53), { protocol: 'UDP', port: 53 }] },
                { to: [destination(fleet, 'intake'),
                    ...keys.map(key => destination(connector(key), 'gateway'))], ports: [tcp(8443)] },
                { to: [{ ipBlock: { cidr: '0.0.0.0/0', except: ['10.0.0.0/8', '172.16.0.0/12',
                    '192.168.0.0/16', '169.254.0.0/16', '168.63.129.16/32'] } }], ports: [tcp(443)] }
            ]
        }
    };
    const pvc = { apiVersion: 'v1', kind: 'PersistentVolumeClaim',
        metadata: { ...metadata, name: 'gateway-certificates' },
        spec: { accessModes: ['ReadWriteOnce'], storageClassName: 'managed-csi',
            resources: { requests: { storage: '1Gi' } } }
    };
    const deployment = { apiVersion: 'apps/v1', kind: 'Deployment', metadata, spec: {
        replicas: 1, strategy: { type: 'Recreate' }, selector: { matchLabels: labels },
        template: { metadata: { labels, annotations: { 'remote-ahp.io/source-sha256': hash } }, spec: {
            automountServiceAccountToken: false, enableServiceLinks: false,
            nodeSelector: { agentpool: 'system', 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' },
            securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000,
                seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
                name: 'tls', image, command: ['caddy', 'run', '--config', '/etc/edge/Caddyfile', '--adapter', 'caddyfile'],
                securityContext: { readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
                ports: [{ name: 'https', containerPort: 8443 }],
                readinessProbe: { tcpSocket: { port: 8443 }, periodSeconds: 5 },
                resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
                env: [{ name: 'XDG_DATA_HOME', value: '/data' }, { name: 'XDG_CONFIG_HOME', value: '/config' }],
                volumeMounts: [{ name: 'edge', mountPath: '/etc/edge', readOnly: true },
                    { name: 'tls', mountPath: '/data' }, { name: 'config', mountPath: '/config' }]
            }],
            volumes: [{ name: 'edge', configMap: { name: config.metadata.name } },
                { name: 'tls', persistentVolumeClaim: { claimName: pvc.metadata.name } },
                { name: 'config', emptyDir: { sizeLimit: '16Mi' } }]
        } }
    } };
    const service = { apiVersion: 'v1', kind: 'Service',
        metadata: { ...metadata, annotations: { 'service.beta.kubernetes.io/azure-dns-label-name': label } },
        spec: { type: 'LoadBalancer', externalTrafficPolicy: 'Local', selector: labels,
            ports: [{ name: 'https', ...tcp(443), targetPort: 8443 }] }
    };
    return [policy, pvc, config, deployment, service];
}
