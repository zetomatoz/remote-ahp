import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { edge } from './edge.mts';

const host = 'ahp-example.westeurope.cloudapp.azure.com';
const intake = 'intake.ahp-fleet.svc.cluster.local';
const worker = (key: string) => 'gateway.ahp-access-' + key + '.svc.cluster.local';
function cert(name: string, ca = false, purpose = 'serverAuth') {
    const input = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    return execFileSync('/bin/sh', ['-c', 'cat | openssl "$@"', 'openssl', 'req', '-new', '-x509', '-key', '/dev/stdin', '-days', '3',
        '-subj', '/CN=' + name, '-addext', 'subjectAltName=DNS:' + name, '-addext', 'extendedKeyUsage=' + purpose,
        '-addext', 'basicConstraints=critical,CA:' + (ca ? 'TRUE' : 'FALSE')], { input, encoding: 'utf8', stdio: 'pipe' });
}
const intakeCert = cert(intake);
const slots = ['1234abcd', '5b0467fe'].map(key => ({ key, cert: cert(worker(key)) }));
const docs: any[] = edge(host, intakeCert, slots);
const [policy, pvc, config, deployment, service] = docs;
const caddy: string = config.data.Caddyfile;

test('Caddy uses an HTTPS-only LoadBalancer, certificate disk and no service token', () => {
    assert.deepEqual(docs.map(d => d.kind), ['NetworkPolicy', 'PersistentVolumeClaim', 'ConfigMap', 'Deployment', 'Service']);
    assert.ok(docs.every(d => d.metadata.namespace === 'ahp-edge'));
    assert.equal(service.spec.type, 'LoadBalancer');
    assert.equal(service.spec.externalTrafficPolicy, 'Local');
    assert.deepEqual(service.spec.ports, [{ name: 'https', port: 443, protocol: 'TCP', targetPort: 8443 }]);
    assert.deepEqual(service.metadata.annotations, { 'service.beta.kubernetes.io/azure-dns-label-name': host.split('.')[0] });
    assert.deepEqual(service.spec.selector, deployment.spec.template.metadata.labels);
    assert.deepEqual(policy.spec.podSelector.matchLabels, service.spec.selector);
    assert.deepEqual(policy.spec.ingress, [{ ports: [{ protocol: 'TCP', port: 8443 }] }]);
    const [dns, privateServices, acme] = policy.spec.egress;
    assert.deepEqual(dns.ports.map((p: any) => p.port), [53, 53]);
    assert.deepEqual(privateServices.to.map((p: any) =>
        [p.namespaceSelector.matchLabels['kubernetes.io/metadata.name'], p.podSelector.matchLabels.app]),
        [['ahp-fleet', 'intake'], ...slots.map(s => ['ahp-access-' + s.key, 'gateway'])]);
    assert.deepEqual(privateServices.ports, [{ protocol: 'TCP', port: 8443 }]);
    assert.deepEqual(acme.ports, [{ protocol: 'TCP', port: 443 }]);
    assert.ok(acme.to[0].ipBlock.except.includes('169.254.0.0/16'));
    const pod = deployment.spec.template.spec;
    assert.equal(pod.automountServiceAccountToken, false);
    assert.equal(pod.nodeSelector.agentpool, 'system');
    assert.equal(pod.securityContext.runAsNonRoot, true);
    assert.equal(pod.containers.length, 1);
    const tls = pod.containers[0];
    assert.match(tls.image, /^docker\.io\/library\/caddy@sha256:[a-f0-9]{64}$/);
    assert.deepEqual(tls.securityContext, { readOnlyRootFilesystem: true, allowPrivilegeEscalation: false,
        capabilities: { drop: ['ALL'] } });
    assert.equal(pod.volumes[0].configMap.name, config.metadata.name);
    assert.equal(config.immutable, true);
    assert.equal(tls.volumeMounts.find((m: any) => m.name === 'tls').mountPath, '/data');
    assert.equal(pod.volumes[1].persistentVolumeClaim.claimName, pvc.metadata.name);
    assert.equal(pvc.spec.storageClassName, 'managed-csi');
    assert.equal(deployment.spec.strategy.type, 'Recreate');
    assert.ok(!JSON.stringify(docs).includes('PRIVATE KEY'));
    assert.match(caddy, /admin off[\s\S]+auto_https disable_redirects[\s\S]+disable_http_challenge/);
});

test('both paths authenticate before dispatch, only intake can assign, no caller route reaches a worker', () => {
    assert.ok(caddy.includes('https://' + host + ':8443'));
    assert.match(caddy, /@prepare \{\s+method GET POST\s+path \/v1\/me\/sandbox\s+header Authorization Bearer\*\s+not header Upgrade \*/);
    assert.match(caddy, /@ahp \{\s+method GET\s+path \/ahp\s+header Upgrade websocket\s+header Authorization Bearer\*/);
    assert.match(caddy, /request_header -X-Ahp-Route\s+request_header -Cookie\s+handle @prepare/);
    assert.doesNotMatch(caddy, /tls_insecure_skip_verify|localhost|127\.0\.0\.1|original|personal|http:\/\//);
    const [prepare, ws] = caddy.split('handle @prepare {')[1].split('handle @ahp {');
    assert.ok(prepare.includes('@unassigned header X-Ahp-Route unassigned'));
    assert.ok(prepare.includes('reverse_proxy https://' + intake + ':8443'));
    assert.ok(!ws.includes('unassigned') && !ws.includes('reverse_proxy https://' + intake));
    for (const branch of [prepare, ws]) {
        assert.ok(branch.includes('forward_auth https://' + intake + ':8443'));
        assert.match(branch, /uri \/select\s+header_up -Upgrade\s+header_up -Connection\s+copy_headers X-Ahp-Route/);
        assert.ok(branch.includes('tls_trust_pool file /etc/edge/intake.crt'));
        for (const { key, cert } of slots) {
            const route = 'header X-Ahp-Route worker-' + key;
            assert.ok(branch.indexOf(route) > branch.indexOf('copy_headers X-Ahp-Route'));
            assert.ok(branch.includes('reverse_proxy https://' + worker(key) + ':8443'));
            assert.ok(branch.includes('tls_server_name ' + worker(key)));
            assert.ok(branch.includes('tls_trust_pool file /etc/edge/' + key + '.crt'));
            assert.equal(config.data[key + '.crt'].trim(), cert.trim());
        }
        assert.equal(branch.split('reverse_proxy ').length, branch.split('header_up -X-Ahp-Route').length);
        assert.ok(branch.includes('respond 403'));
    }
    assert.equal(caddy.split('header_up Host ' + host).length - 1, 3 + 2 * slots.length);
    assert.equal(caddy.split('respond 403').length - 1, 3);
});

test('reject unknown hosts, dynamic destinations, incorrect TLS pins and mixed public/private material', () => {
    for (const name of [host + '.invalid', host + ':443', host + '\nrespond 200', 'a..westeurope.cloudapp.azure.com'])
        assert.throws(() => edge(name, intakeCert, slots), /hostname/);
    for (const invalid of [[], [slots[0], slots[0]], [{ ...slots[0], key: 'bad/slot' }]])
        assert.throws(() => edge(host, intakeCert, invalid), /slots/);
    for (const pem of [cert(intake, true), cert(intake, false, 'clientAuth'), slots[0].cert,
        intakeCert + slots[0].cert, intakeCert + '\n-----BEGIN PRIVATE KEY-----'])
        assert.throws(() => edge(host, pem, slots), /certificate/);
    assert.throws(() => edge(host, intakeCert, [{ ...slots[0], cert: slots[1].cert }]), /certificate/);
    const [,, next] = edge(host, cert(intake), slots);
    assert.notEqual(next.metadata.name, config.metadata.name);
});
