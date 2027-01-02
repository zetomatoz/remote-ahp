// The OpenShell template cannot prove what Kubernetes admitted. Inspect the one
// named Pod before sealing a direct binding, renewing its bearer or starting AHP.
import { isDeepStrictEqual as same } from 'node:util';
import { runtime } from '../first-use.mts';
import { directPod } from '../slot-access.mts';

export type ReadPod = (path: string) => Promise<any>;
const namespace = 'remote-ahp-workloads';
const bootstrap = 'openshell-sandbox-bootstrap';
const binary = '/.openshell/runtime/openshell-sandbox';
// OpenShell v0.1.15. A private mirror may serve the same digest.
const digest = '@sha256:89ee836d5b95da3a4faeca95cab257872a371f392ff2b2dc8d0d7b431cb3be4d';

type Mount = [name: string, path: string, readOnly?: boolean, subPath?: string];
function mounts(c: any, ...expected: Mount[]) {
    return c.volumeMounts?.length === expected.length &&
        expected.every(([name, path, ro = false, sub]) => c.volumeMounts.some((m: any) =>
            m.name === name && m.mountPath === path && (m.readOnly ?? false) === ro && m.subPath === sub &&
            !m.subPathExpr && !m.mountPropagation));
}

function isolated(c: any, group: number) {
    const ctx = c.securityContext;
    return !ctx?.privileged && ctx?.runAsUser === 1000 && ctx.runAsGroup === group && ctx.runAsNonRoot === true &&
        ctx.readOnlyRootFilesystem === true && ctx.allowPrivilegeEscalation === false &&
        ctx.capabilities?.drop?.includes('ALL') && !ctx.capabilities.add?.length &&
        (!ctx.seccompProfile || ctx.seccompProfile.type === 'RuntimeDefault') &&
        !c.volumeDevices?.length && !c.args?.length && !c.restartPolicy && !c.lifecycle &&
        !c.envFrom?.length && !c.env?.some((e: any) => e.valueFrom);
}

// driver.rs builds these variables from the approved spec and resolved IDs.
// The sandbox runtime supplies the trace relay to child processes separately.
function environment(agent: any, init: any, seed: any) {
    if (init.env?.length || !same(seed.env, [{ name: 'OPENSHELL_SANDBOX_GID', value: '1000' }])) return false;
    const vars = new Map<string, string>(agent.env.map((e: any) => [e.name, e.value ?? '']));
    if (vars.size !== agent.env.length) return false;
    vars.delete('OPENSHELL_LOG_LEVEL');
    return vars.size === 5 && vars.get('HOME') === '/sandbox/home' &&
        vars.get('OPENSHELL_SANDBOX_UID') === '1000' && vars.get('OPENSHELL_SANDBOX_GID') === '1000' &&
        vars.get('OPENSHELL_OCI_IMAGE_USER') === '' && ['true', 'false'].includes(vars.get('OPENSHELL_TELEMETRY_ENABLED')!);
}

export async function verifyDirectPod(read: ReadPod, workspace: string, name: string, id: string, image: string) {
    const podName = directPod(workspace, name);
    const { metadata: m, spec: p, status } = await read('/api/v1/namespaces/' + namespace + '/pods/' + podName);
    const owner = m.ownerReferences?.find((o: any) => o.controller === true);
    if (m.name !== podName || m.namespace !== namespace || m.deletionTimestamp || status?.phase !== 'Running' ||
        owner?.kind !== 'Sandbox' || owner.name !== podName || !owner.uid ||
        !['agents.x-k8s.io/v1alpha1', 'agents.x-k8s.io/v1beta1'].includes(owner.apiVersion) ||
        m.labels?.['openshell.ai/boundary-pair'] !== id || m.labels?.['openshell.ai/boundary-role'] !== 'workload' ||
        m.annotations?.['openshell.ai/sandbox-id'] !== id || m.labels?.['azure.workload.identity/use'] === 'true' ||
        p.runtimeClassName !== runtime || p.shareProcessNamespace || p.restartPolicy !== 'Never' || p.dnsPolicy !== 'None' ||
        !same(p.dnsConfig?.nameservers, ['127.0.0.53'])) throw Error('Unexpected direct workload');

    const [agent] = p.containers, [init, seed] = p.initContainers ?? [];
    const ctx = p.securityContext;
    if (p.serviceAccountName !== 'openshell-sandbox' || p.automountServiceAccountToken !== false ||
        p.hostNetwork || p.hostPID || p.hostIPC || p.ephemeralContainers?.length || p.containers.length !== 1 ||
        ctx?.runAsNonRoot !== true || ctx.seccompProfile?.type !== 'RuntimeDefault' ||
        ctx.runAsUser !== 1000 || ctx.runAsGroup !== 1000 || ctx.fsGroup !== 1000 ||
        ctx.supplementalGroups?.length || (ctx.supplementalGroupsPolicy ?? 'Strict') !== 'Strict' ||
        agent.name !== 'agent' || agent.image !== image ||
        p.initContainers?.length !== 2 || init.name !== bootstrap || !init.image?.endsWith(digest) ||
        seed.name !== 'workspace-init' || seed.image !== image ||
        !isolated(agent, 1000) || !isolated(init, 1000) || !isolated(seed, 0) ||
        !environment(agent, init, seed) ||
        !same(agent.command, [binary, '--bootstrap', '/.openshell/state/bootstrap/boundary.json']) ||
        !same(init.command, ['/openshell-sandbox', 'bootstrap']) || !same(seed.command, [binary, 'seed-private-workspace']))
        throw Error('Unexpected direct containers');

    // The only secret belongs to the trusted bootstrap init. Never expose it,
    // a service account token, an alternate executable or another PVC to the guest.
    const volumes = new Map<string, any>(p.volumes.map((v: any) => [v.name, v]));
    const uid = volumes.get('openshell-pod-identity')?.downwardAPI?.items;
    const tmp = volumes.get('remote-ahp-tmp')?.emptyDir;
    const staged: Mount = ['openshell-runtime', '/.openshell/runtime', true];
    const state: Mount = ['openshell-runtime-state', '/.openshell/state'];
    const claim = volumes.get('workspace')?.persistentVolumeClaim;
    if (p.volumes.length !== 7 || claim?.claimName !== 'workspace-' + podName || claim.readOnly ||
        p.volumes.some((v: any) => v.hostPath || v.projected || v.csi || v.nfs || v.ephemeral ||
            (v.secret && v.name !== bootstrap) || (v.persistentVolumeClaim && v.name !== 'workspace')) ||
        !volumes.get(bootstrap)?.secret?.secretName?.startsWith('os-sandbox-' + id + '-') ||
        uid?.length !== 1 || uid[0].path !== 'uid' ||
        uid[0].fieldRef?.fieldPath !== 'metadata.uid' || tmp?.medium !== 'Memory' || tmp.sizeLimit !== '256Mi' ||
        !['openshell-runtime', 'openshell-runtime-state', 'openshell-run'].every(n => volumes.get(n)?.emptyDir?.medium === 'Memory') ||
        !mounts(init, [bootstrap, '/.openshell/bootstrap-input', true], ['openshell-runtime', '/.openshell/runtime'], state) ||
        !mounts(seed, ['workspace', '/mnt/openshell-workspace'], staged) ||
        !mounts(agent, staged, state, ['openshell-pod-identity', '/.openshell/pod-identity', true], ['openshell-run', '/run'],
            ['workspace', '/sandbox', false, 'sandbox'], ['remote-ahp-tmp', '/tmp']))
        throw Error('Unexpected direct mounts');
}
