// Pod projection based on OpenShell 0.1.15 driver.rs (sandbox runtime boundary
// and private PVC seeding), with the two Remote AHP admission mutations.
import { runtime } from '../first-use.mts';
import { directPod } from '../slot-access.mts';
import { randomUUID } from 'node:crypto';

export function directPodFixture(workspace: string, name: string, id: string, image: string): any {
    const pod = directPod(workspace, name);
    const security = (runAsGroup = 1000) => ({
        runAsUser: 1000, runAsGroup, runAsNonRoot: true,
        readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }
    });
    const runtimeMount = { name: 'openshell-runtime', mountPath: '/.openshell/runtime' };
    const state = { name: 'openshell-runtime-state', mountPath: '/.openshell/state' };
    const binary = '/.openshell/runtime/openshell-sandbox';
    const gid = { name: 'OPENSHELL_SANDBOX_GID', value: '1000' };
    return {
        metadata: {
            namespace: 'remote-ahp-workloads', name: pod,
            ownerReferences: [{ controller: true, kind: 'Sandbox', name: pod, uid: randomUUID(), apiVersion: 'agents.x-k8s.io/v1beta1' }],
            labels: { 'openshell.ai/boundary-pair': id, 'openshell.ai/boundary-role': 'workload' },
            annotations: { 'openshell.ai/sandbox-id': id }
        },
        status: { phase: 'Running' },
        spec: {
            runtimeClassName: runtime, serviceAccountName: 'openshell-sandbox', automountServiceAccountToken: false,
            restartPolicy: 'Never', dnsPolicy: 'None', dnsConfig: { nameservers: ['127.0.0.53'] },
            securityContext: {
                runAsUser: 1000, runAsGroup: 1000, runAsNonRoot: true, fsGroup: 1000,
                supplementalGroupsPolicy: 'Strict', seccompProfile: { type: 'RuntimeDefault' }
            },
            volumes: [
                { name: 'workspace', persistentVolumeClaim: { claimName: 'workspace-' + pod } },
                { name: 'remote-ahp-tmp', emptyDir: { medium: 'Memory', sizeLimit: '256Mi' } },
                { name: 'openshell-runtime', emptyDir: { medium: 'Memory' } },
                { name: 'openshell-runtime-state', emptyDir: { medium: 'Memory' } },
                { name: 'openshell-sandbox-bootstrap', secret: { secretName: 'os-sandbox-' + id + '-123456789abc' } },
                { name: 'openshell-run', emptyDir: { medium: 'Memory' } },
                { name: 'openshell-pod-identity', downwardAPI: { items: [{ path: 'uid', fieldRef: { fieldPath: 'metadata.uid' } }] } }
            ],
            initContainers: [
                {
                    name: 'openshell-sandbox-bootstrap', command: ['/openshell-sandbox', 'bootstrap'], securityContext: security(),
                    image: 'quay.io/ai-openshell/sandbox@sha256:89ee836d5b95da3a4faeca95cab257872a371f392ff2b2dc8d0d7b431cb3be4d',
                    volumeMounts: [{ name: 'openshell-sandbox-bootstrap', mountPath: '/.openshell/bootstrap-input', readOnly: true },
                        runtimeMount, { ...state }]
                },
                {
                    name: 'workspace-init', image, command: [binary, 'seed-private-workspace'], securityContext: security(0),
                    env: [{ ...gid }], volumeMounts: [{ name: 'workspace', mountPath: '/mnt/openshell-workspace' }, { ...runtimeMount, readOnly: true }]
                }
            ],
            containers: [{
                name: 'agent', image, command: [binary, '--bootstrap', '/.openshell/state/bootstrap/boundary.json'],
                env: [{ name: 'HOME', value: '/sandbox/home' }, { name: 'OPENSHELL_TELEMETRY_ENABLED', value: 'true' },
                { name: 'OPENSHELL_OCI_IMAGE_USER' }, { name: 'OPENSHELL_SANDBOX_UID', value: '1000' }, gid],
                securityContext: security(), volumeMounts: [
                    { name: 'workspace', mountPath: '/sandbox', subPath: 'sandbox' }, { name: 'remote-ahp-tmp', mountPath: '/tmp' },
                    { ...runtimeMount, readOnly: true }, state, { name: 'openshell-run', mountPath: '/run' },
                    { name: 'openshell-pod-identity', mountPath: '/.openshell/pod-identity', readOnly: true }
                ]
            }]
        }
    };
}
