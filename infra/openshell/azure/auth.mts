// All private files live in a new operator-only directory until the installer
// submits the Secrets. The CA signing key is only ever passed over stdin.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { uuid } from '../identity.mts';

export const system = 'remote-ahp-system', fleet = 'ahp-fleet', workloads = 'remote-ahp-workloads';
export const connector = (key: string) => 'ahp-access-' + key;
export const intakeName = 'intake.' + fleet + '.svc.cluster.local';
export const connectorName = (key: string) => 'gateway.' + connector(key) + '.svc.cluster.local';
const days = '90';

export function checkSlots(keys: string[]) {
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 64 || new Set(keys).size !== keys.length ||
        keys.some(k => typeof k !== 'string' || !/^[a-f0-9]{8}$/.test(k))) throw Error('Invalid gateway slots');
}

// Both exporters append their signal path. Allow plaintext only to an in-cluster service.
export function checkOtel(endpoint: string) {
    const url = new URL(endpoint);
    const cluster = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.svc\.cluster\.local$/.test(url.hostname);
    if (endpoint !== url.origin || !(url.protocol === 'https:' || (cluster && url.protocol === 'http:')) ||
        url.port === '0') throw Error('Expected a trusted OTLP HTTP base URL without credentials or path');
}

function key() {
    return generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
        .export({ format: 'pem', type: 'pkcs8' }).toString();
}

export function generate(dir: string, issuer: string, tenant: string, keys: string[], otel: string) {
    checkSlots(keys);
    checkOtel(otel);
    const parts = /^https:\/\/[a-z][a-z0-9]+\.oic\.prod-aks\.azure\.com\/([^/]+)\/([^/]+)\/$/.exec(issuer);
    if (!isAbsolute(dir) || !parts || parts[1] !== tenant || !uuid.test(tenant) || !uuid.test(parts[2]))
        throw Error('Expected an absolute directory and the exact AKS issuer URL');
    mkdirSync(dir, { mode: 0o700 });
    const save = (name: string, data: string) =>
        writeFileSync(join(dir, name), data, { flag: 'wx', mode: 0o600 });
    function openssl(input: string, ...args: string[]) {
        try {
            // Node supplies a socket as stdin on Linux. Reopen only a real
            // pipe through /dev/stdin. No parameters are evaluated by the shell.
            return execFileSync('/bin/sh', ['-c', 'cat | openssl "$@"', 'openssl', ...args],
                { input, cwd: dir, encoding: 'utf8', timeout: 10000, stdio: 'pipe' });
        } catch { throw Error('Certificate generation requires OpenSSL 3 and a POSIX shell'); }
    }
    const root = key();
    save('gateway-ca.crt', openssl(root, 'req', '-new', '-x509', '-key', '/dev/stdin', '-days', days,
        '-subj', '/CN=Remote AHP', '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
        '-addext', 'keyUsage=critical,keyCertSign,cRLSign'));
    function leaf(name: string, subject: string, san?: string, selfSigned = false) {
        const secret = key();
        const args = ['req', '-new', '-key', '/dev/stdin', '-subj', subject,
            '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'keyUsage=critical,digitalSignature',
            '-addext', 'extendedKeyUsage=' + (san ? 'serverAuth' : 'clientAuth')];
        if (san) args.push('-addext', 'subjectAltName=' + san);
        let cert: string;
        if (selfSigned) cert = openssl(secret, ...args, '-x509', '-days', days);
        else {
            save('leaf.csr', openssl(secret, ...args));
            cert = openssl(root, 'x509', '-req', '-in', 'leaf.csr', '-CA', 'gateway-ca.crt',
                '-CAkey', '/dev/stdin', '-days', days, '-set_serial', '0x' + randomBytes(16).toString('hex'),
                '-copy_extensions', 'copy');
            unlinkSync(join(dir, 'leaf.csr'));
        }
        save(name + '.crt', cert);
        save(name + '.key', secret);
    }

    leaf('openshell-server-tls', '/CN=openshell',
        'DNS:openshell,DNS:openshell.remote-ahp-system.svc,DNS:openshell.remote-ahp-system.svc.cluster.local,DNS:localhost,IP:127.0.0.1');
    leaf('openshell-client-tls', '/CN=openshell-client');
    const principals: Record<string, string> = {};
    for (const name of ['admin', ...keys]) {
        const id = randomUUID();
        principals[name] = id;
        leaf(name, '/CN=' + id + '/OU=remote-ahp-' + (name === 'admin' ? 'admin' : 'user'));
    }
    leaf('intake', '/CN=' + intakeName, 'DNS:' + intakeName, true);
    for (const k of keys) {
        const dns = connectorName(k);
        leaf('gateway-' + k, '/CN=' + dns, 'DNS:' + dns, true);
    }

    // Stock v0.1.15 maps mTLS certificate OUs to roles only with OIDC policy
    // configured. A Kubernetes token must never double as an admin certificate.
    const exporter = { enabled: true, protocol: 'http/protobuf', endpoint: otel };
    const values = { gatewayConfig: {
        'openshell.gateway.mtls_auth': { enabled: true, operator_enabled: false },
        'openshell.gateway.oidc': { issuer, audience: 'remote-ahp-' + randomUUID(), roles_claim: 'remote_ahp_roles',
            admin_role: 'remote-ahp-admin', user_role: 'remote-ahp-user', scopes_claim: '' },
        'openshell.gateway.otlp.ocsf': exporter,
        'openshell.gateway.otlp.agent': exporter
    } };
    save('auth-values.yaml', JSON.stringify(values, null, 2) + '\n');
    save('principals.json', JSON.stringify(principals) + '\n');
}

// Send this list directly to kubectl create on stdin. Helm's certgen hook
// reuses these two pre-created TLS pairs and generates the sandbox JWT key.
export function secrets(dir: string, keys: string[]): object[] {
    checkSlots(keys);
    const read = (name: string) => readFileSync(join(dir, name), 'base64');
    const ca = { 'ca.crt': read('gateway-ca.crt') };
    const secret = (namespace: string, name: string, pair?: string) => ({
        apiVersion: 'v1', kind: 'Secret', metadata: { name, namespace },
        type: name === 'openshell-server-tls' ? 'kubernetes.io/tls' : 'Opaque',
        data: { ...(name.startsWith('openshell-') ? ca : {}),
            ...(pair ? { 'tls.crt': read(pair + '.crt'), 'tls.key': read(pair + '.key') } : {}) }
    });
    return [
        secret(system, 'openshell-server-tls', 'openshell-server-tls'),
        secret(system, 'openshell-client-tls', 'openshell-client-tls'),
        secret(workloads, 'openshell-client-tls'),
        secret(fleet, 'platform', 'admin'),
        secret(fleet, 'server', 'intake'),
        ...keys.flatMap(k => [secret(connector(k), 'platform', k), secret(connector(k), 'server', 'gateway-' + k)])
    ];
}
