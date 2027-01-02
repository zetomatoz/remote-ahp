import assert from 'node:assert/strict';
import { createPrivateKey, randomUUID, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { checkOtel, connector, generate, secrets, system, workloads } from './auth.mts';
import { initial, publicEdge, services, type Config } from './manifest.mts';
import { directPod } from '../slot-access.mts';
import { runtime, uuid } from '../identity.mts';

const keys = ['1234abcd', '5b0467fe'];
const tenant = randomUUID(), issuer = 'https://northeurope.oic.prod-aks.azure.com/' + tenant + '/' + randomUUID() + '/';
const otel = 'https://collector.example:4318';
const config: Config = {
    tenant, keys, apiId: randomUUID(), clientId: randomUUID(), host: 'ahp-example.northeurope.cloudapp.azure.com',
    image: 'example.azurecr.io/remote-ahp@sha256:' + '1'.repeat(64), foundry: 'example', inferenceClient: randomUUID(),
    deployment: 'custom-nano'
};
function fresh(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), 'ahp-tls-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return join(root, 'auth');
}

test('both OTLP signals use one operator endpoint, without guest-selected labels or credentials', t => {
    const dir = fresh(t);
    for (const invalid of [issuer.slice(0, -1), issuer.replace(tenant, randomUUID()),
        issuer.replace('https:', 'http:'), issuer + 'extra']) {
        assert.throws(() => generate(dir, invalid, tenant, keys, otel));
    }
    for (const invalid of ['http://collector.example', 'https://user:pass@example.org', 'https://example.org/v1/logs',
        otel + '?ignored=1', 'file:///tmp/collector', 'http://service.ns.svc.cluster.local.example:4318']) {
        assert.throws(() => checkOtel(invalid));
    }
    checkOtel('http://collector.monitoring.svc.cluster.local:4318');
    generate(dir, issuer, tenant, keys, otel);
    assert.throws(() => generate(dir, issuer, tenant, keys, otel));
    const cfg = JSON.parse(readFileSync(join(dir, 'auth-values.yaml'), 'utf8')).gatewayConfig;
    for (const name of ['ocsf', 'agent']) {
        assert.deepEqual(cfg['openshell.gateway.otlp.' + name], { enabled: true, protocol: 'http/protobuf', endpoint: otel });
    }
    const values = readFileSync(new URL('values.yaml', import.meta.url), 'utf8');
    assert.match(values, /capture_sandbox_labels: \[owner-id\]/);
    assert.ok(values.includes('defaultRuntimeClassName: ' + runtime + '\n'));
    assert.doesNotMatch(values, /^\s*supervisor_topology:/m);
    assert.deepEqual(cfg['openshell.gateway.mtls_auth'], { enabled: true, operator_enabled: false });
    const oidc = cfg['openshell.gateway.oidc'];
    assert.equal(oidc.issuer, issuer);
    assert.equal(oidc.roles_claim, 'remote_ahp_roles');
    assert.match(oidc.audience, /^remote-ahp-[a-f0-9-]{36}$/);

    const material: any[] = secrets(dir, keys);
    const peer = material.find(d => d.metadata.namespace === workloads);
    assert.deepEqual(Object.keys(peer.data), ['ca.crt']);
    const ca = new X509Certificate(Buffer.from(peer.data['ca.crt'], 'base64'));
    assert.ok(ca.ca && ca.verify(ca.publicKey));
    assert.equal(statSync(dir).mode & 0o077, 0);
    const files = readdirSync(dir);
    assert.equal(files.filter(f => f.endsWith('.key')).length, material.length - 1);
    for (const file of files) assert.equal(statSync(join(dir, file)).mode & 0o077, 0);
    const principals = JSON.parse(readFileSync(join(dir, 'principals.json'), 'utf8'));
    assert.equal(new Set(Object.values(principals)).size, 3);
    for (const { metadata: { namespace, name }, data } of material) {
        if (namespace === workloads) continue;
        const cert = new X509Certificate(Buffer.from(data['tls.crt'], 'base64'));
        assert.ok(!cert.ca && cert.checkPrivateKey(createPrivateKey(Buffer.from(data['tls.key'], 'base64'))));
        if (name === 'server') {
            assert.ok(cert.verify(cert.publicKey) && !cert.verify(ca.publicKey));
            continue;
        }
        assert.ok(cert.verify(ca.publicKey));
        if (namespace === system) {
            assert.equal(data['ca.crt'], peer.data['ca.crt']);
            if (name === 'openshell-server-tls') assert.ok(cert.checkHost('openshell.remote-ahp-system.svc.cluster.local'));
        } else {
            const key = namespace === 'ahp-fleet' ? 'admin' : namespace.slice('ahp-access-'.length);
            assert.match(principals[key], uuid);
            assert.equal(cert.subject, 'CN=' + principals[key] + '\nOU=' + (key === 'admin' ? oidc.admin_role : oidc.user_role));
        }
    }
});

test('the provisioner alone has workload identity and each connector can inspect only its own sandbox', t => {
    const dir = fresh(t);
    const journals = keys.map(() => randomUUID());
    const claimsUid = randomUUID();
    generate(dir, issuer, tenant, keys, otel);
    for (const invalid of [[], [keys[0], keys[0]], ['bad/slot']]) assert.throws(() => initial(tenant, invalid));
    const resources: any[] = initial(tenant, keys);
    assert.equal(resources.find(d => d.metadata.name === 'claims').data, undefined);
    for (const key of keys) {
        const journal = resources.find(d => d.metadata.namespace === connector(key) && d.kind === 'ConfigMap');
        assert.deepEqual(journal.data, { phase: 'free', tenant, workspace: 'ahp-' + key, name: 'personal' });
    }
    assert.throws(() => services(config, dir, claimsUid, []));
    assert.throws(() => services(config, dir, claimsUid, [journals[0], journals[0]]));
    assert.throws(() => services({ ...config, inferenceClient: config.clientId }, dir, claimsUid, journals));
    const items: any[] = services(config, dir, claimsUid, journals);
    const all = items.filter(o => o.kind === 'Deployment');
    assert.equal(all.length, 2 + keys.length);
    for (const { metadata: { name }, spec } of all) {
        const pod = spec.template.spec, admin = name === 'provisioner';
        assert.equal(pod.automountServiceAccountToken, false);
        assert.equal(pod.volumes.some((v: any) => v.name === 'entra'), admin);
        assert.equal(pod.volumes.some((v: any) => v.name === 'platform'), name !== 'intake');
        assert.equal(pod.volumes.some((v: any) => v.name === 'tls'), !admin);
        assert.equal(pod.containers[0].securityContext.readOnlyRootFilesystem, true);
    }
    assert.ok(!items.some(o => o.kind === 'Service' && (o.metadata.name === 'provisioner' || o.spec.type !== 'ClusterIP')));
    const roles = items.filter(o => o.kind === 'Role' && o.metadata.namespace === workloads);
    assert.deepEqual(roles.map(o => o.rules[0].resourceNames[0]), keys.map(k => directPod('ahp-' + k, 'personal')));
    for (const role of roles) {
        assert.deepEqual(role.rules[0].verbs, ['get']);
        const binding = items.find(o => o.kind === 'RoleBinding' && o.metadata.name === role.metadata.name);
        assert.deepEqual(binding.subjects.map((s: any) => s.namespace), ['ahp-fleet', connector(role.metadata.name.slice(5))]);
    }
    const admin = items.find(o => o.data?.['renewal.json']);
    assert.equal(admin.metadata.namespace, 'ahp-fleet');
    const plan = JSON.parse(admin.data['renewal.json']);
    assert.equal(plan.clientId, config.inferenceClient);
    assert.equal(plan.account, config.foundry);
    assert.deepEqual(plan.slots, keys.map(key => ({ key, image: config.image })));
    for (const item of items.filter(o => o.data?.['slot.json'])) {
        const slot = JSON.parse(item.data['slot.json']);
        assert.equal(slot.deployment, config.deployment);
        assert.equal(slot.ownerId, '');
        assert.equal(slot.image, config.image);
    }
    const edge = publicEdge(config, dir);
    assert.equal(edge.at(-1)?.kind, 'Service');
    assert.ok(!JSON.stringify([...items, ...edge]).includes('-----BEGIN PRIVATE KEY-----'));
});
