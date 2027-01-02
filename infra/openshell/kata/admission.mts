// Dedicated supervisors relay agent traces in stock 0.1.15. They share the namespace
// with guests, but only the gateway may create one. Mutation is workload-only.
import { runtime } from '../first-use.mts';
const work = 'remote-ahp-workloads';

// Stock OpenShell 0.1.15.
export const bootstrapDigest = '@sha256:89ee836d5b95da3a4faeca95cab257872a371f392ff2b2dc8d0d7b431cb3be4d';
const apiVersion = 'admissionregistration.k8s.io/v1';
const metadata = { name: 'remote-ahp-guest' };
const namespaceSelector = { matchLabels: { 'kubernetes.io/metadata.name': work } };
const workloads = { matchLabels: { 'openshell.ai/boundary-role': 'workload' } };
const rule = { apiGroups: [''], apiVersions: ['v1'], operations: ['CREATE'], resources: ['pods'] };
const binding = { policyName: metadata.name, matchResources: { namespaceSelector } };

const patch = `Object{
  spec: Object.spec{
    containers: object.spec.containers.filter(c, c.name == 'agent').map(c,
      Object.spec.containers{
        name: c.name,
        securityContext: Object.spec.containers.securityContext{readOnlyRootFilesystem: true},
        volumeMounts: has(c.volumeMounts) && c.volumeMounts.exists(m,
          m.name == 'remote-ahp-tmp' || m.mountPath == '/' || m.mountPath == '/tmp' || m.mountPath.startsWith('/tmp/'))
          ? []
          : [Object.spec.containers.volumeMounts{name: 'remote-ahp-tmp', mountPath: '/tmp'}]
      }),
    volumes: has(object.spec.volumes) && object.spec.volumes.exists(v, v.name == 'remote-ahp-tmp')
      ? []
      : [Object.spec.volumes{
          name: 'remote-ahp-tmp',
          emptyDir: Object.spec.volumes.emptyDir{medium: 'Memory', sizeLimit: '256Mi'}
        }]
  }
}`;

// A garbage collector may remove foregroundDeletion on a terminating supervisor.
// Preserve the original narrow exception. Never accept a new or changed Pod spec here.
const variables = [
    {
        name: 'supervisor',
        expression: `has(object.metadata.labels) && 'openshell.ai/boundary-role' in object.metadata.labels &&
          object.metadata.labels['openshell.ai/boundary-role'] == 'supervisor'`
    },
    {
        name: 'finalizing',
        expression: `request.operation == 'UPDATE' && oldObject != null &&
          has(oldObject.metadata.deletionTimestamp) && has(object.metadata.deletionTimestamp) &&
          object.metadata.deletionTimestamp == oldObject.metadata.deletionTimestamp &&
          object.metadata.uid == oldObject.metadata.uid && object.metadata.name == oldObject.metadata.name &&
          object.metadata.namespace == oldObject.metadata.namespace && object.spec == oldObject.spec &&
          object.metadata.labels == oldObject.metadata.labels &&
          (has(object.metadata.annotations) ? object.metadata.annotations : {}) ==
            (has(oldObject.metadata.annotations) ? oldObject.metadata.annotations : {}) &&
          (has(object.metadata.ownerReferences) ? object.metadata.ownerReferences : []) ==
            (has(oldObject.metadata.ownerReferences) ? oldObject.metadata.ownerReferences : []) &&
          (has(object.metadata.deletionGracePeriodSeconds) ? object.metadata.deletionGracePeriodSeconds : -1) ==
            (has(oldObject.metadata.deletionGracePeriodSeconds) ? oldObject.metadata.deletionGracePeriodSeconds : -1) &&
          has(oldObject.metadata.finalizers) && 'foregroundDeletion' in oldObject.metadata.finalizers &&
          (has(object.metadata.finalizers) ? object.metadata.finalizers : []) ==
            oldObject.metadata.finalizers.filter(f, f != 'foregroundDeletion')`
    }
];

const supervisorChecks = [
    {
        expression: `!variables.supervisor || (
          (request.userInfo.username == 'system:serviceaccount:remote-ahp-system:openshell' || variables.finalizing) &&
          object.metadata.labels['openshell.ai/managed-by'] == 'openshell' &&
          object.metadata.labels['openshell.ai/component'] == 'supervisor' &&
          object.metadata.labels['openshell.ai/gateway-id'] == 'openshell' &&
          object.metadata.name == 'os-supervisor-' + object.metadata.labels['openshell.ai/boundary-pair'] &&
          !has(object.spec.runtimeClassName) &&
          (!has(object.spec.initContainers) || object.spec.initContainers.size() == 0) &&
          (!has(object.spec.ephemeralContainers) || object.spec.ephemeralContainers.size() == 0) &&
          object.spec.containers.size() == 1 && object.spec.containers[0].name == 'supervisor' &&
          object.spec.containers[0].image.endsWith('@sha256:98c60b037187a12fbe8cb5a19cf005f5891e82d911b717c865fa50d01dd98460') &&
          object.spec.containers[0].command[0] == '/openshell-supervisor' &&
          object.spec.containers[0].securityContext.readOnlyRootFilesystem)`,
        message: 'Only the gateway can launch the pinned, read-only dedicated supervisor.'
    },
    {
        expression: `!variables.supervisor || (
          object.spec.serviceAccountName == 'openshell-sandbox' &&
          has(object.spec.automountServiceAccountToken) && !object.spec.automountServiceAccountToken &&
          object.spec.volumes.filter(v, has(v.projected)).size() == 1 &&
          object.spec.volumes.all(v,
            (v.name == 'sa-token' && has(v.projected) && v.projected.sources.size() == 1 &&
              v.projected.sources[0].serviceAccountToken.audience == 'openshell-gateway') ||
            (v.name == 'bootstrap' && has(v.secret) &&
              v.secret.secretName.startsWith('os-supervisor-' + object.metadata.labels['openshell.ai/boundary-pair'] + '-')) ||
            (v.name == 'client-tls' && has(v.secret) && v.secret.secretName == 'openshell-client-tls' &&
              v.secret.items.size() == 1 && v.secret.items[0].key == 'ca.crt') ||
            (v.name in ['run', 'logs'] && has(v.emptyDir))) &&
          !has(object.spec.containers[0].envFrom) &&
          object.spec.containers[0].env.all(e, !has(e.valueFrom)))`,
        message: 'Dedicated supervisors require the gateway token audience and only stock mounts.'
    }
];

const workloadChecks = [
    {
        expression: `has(object.metadata.labels) &&
          'openshell.ai/boundary-role' in object.metadata.labels &&
          object.metadata.labels['openshell.ai/boundary-role'] == 'workload' &&
          has(object.spec.runtimeClassName) && object.spec.runtimeClassName == '${runtime}' &&
          object.spec.containers.size() == 1 && object.spec.containers[0].name == 'agent' &&
          (!has(object.spec.ephemeralContainers) || object.spec.ephemeralContainers.size() == 0)`,
        message: 'Only a single OpenShell agent using the isolated Kata runtime is allowed.'
    },
    {
        expression: `has(object.spec.automountServiceAccountToken) && !object.spec.automountServiceAccountToken &&
          object.spec.serviceAccountName == 'openshell-sandbox' &&
          has(object.spec.volumes) &&
          object.spec.volumes.all(v, !has(v.projected) && !has(v.hostPath) &&
            (has(v.emptyDir) || has(v.persistentVolumeClaim) || has(v.downwardAPI) || has(v.secret))) &&
          (!has(object.spec.hostNetwork) || !object.spec.hostNetwork) &&
          (!has(object.spec.hostPID) || !object.spec.hostPID) &&
          (!has(object.spec.hostIPC) || !object.spec.hostIPC)`,
        message: 'No guest service account tokens, projected volumes, host paths or host namespaces.'
    },
    {
        // v0.1.15 gives the bootstrap init a generation-specific Secret. The agent and
        // private workspace seeder never mount it. No environment can import a Secret.
        expression: `'openshell.ai/boundary-pair' in object.metadata.labels &&
          object.spec.volumes.filter(v, has(v.secret)).size() == 1 &&
          object.spec.volumes.filter(v, has(v.secret)).all(v,
            v.name == 'openshell-sandbox-bootstrap' &&
            v.secret.secretName.startsWith('os-sandbox-' + object.metadata.labels['openshell.ai/boundary-pair'] + '-')) &&
          has(object.spec.initContainers) && object.spec.initContainers.size() == 2 &&
          object.spec.initContainers[0].name == 'openshell-sandbox-bootstrap' &&
          object.spec.initContainers[0].image.endsWith('${bootstrapDigest}') &&
          object.spec.initContainers[1].name == 'workspace-init' &&
          object.spec.initContainers[1].volumeMounts.all(m, m.name != 'openshell-sandbox-bootstrap') &&
          object.spec.containers.all(c, c.volumeMounts.all(m, m.name != 'openshell-sandbox-bootstrap')) &&
          object.spec.containers.all(c, !has(c.envFrom) && (!has(c.env) || c.env.all(e, !has(e.valueFrom)))) &&
          object.spec.initContainers.all(c, !has(c.envFrom) && (!has(c.env) || c.env.all(e, !has(e.valueFrom))))`,
        message: 'Only the OpenShell bootstrap init may consume its sandbox Secret.'
    },
    {
        expression: `object.spec.containers.all(c,
          has(c.resources) && has(dyn(c.resources).requests) && has(dyn(c.resources).limits) &&
          'cpu' in dyn(c.resources).requests && 'memory' in dyn(c.resources).requests &&
          'cpu' in dyn(c.resources).limits && 'memory' in dyn(c.resources).limits)`,
        message: 'Set explicit agent CPU and memory requests and limits.'
    },
    {
        expression: `object.spec.containers.all(c, has(c.securityContext) &&
          has(c.securityContext.readOnlyRootFilesystem) && c.securityContext.readOnlyRootFilesystem) &&
          (!has(object.spec.initContainers) || object.spec.initContainers.all(c,
            has(c.securityContext) && has(c.securityContext.readOnlyRootFilesystem) &&
            c.securityContext.readOnlyRootFilesystem &&
            (!has(c.volumeMounts) || c.volumeMounts.all(m, m.name != 'remote-ahp-tmp'))))`,
        message: 'All roots must be read-only and only the agent can mount the scratch volume.'
    },
    {
        expression: `has(object.spec.volumes) &&
          object.spec.volumes.filter(v, v.name == 'remote-ahp-tmp').size() == 1 &&
          object.spec.volumes.filter(v, v.name == 'remote-ahp-tmp').all(v,
            has(v.emptyDir) && has(v.emptyDir.medium) && v.emptyDir.medium == 'Memory' &&
            has(dyn(v.emptyDir).sizeLimit) && dyn(v.emptyDir).sizeLimit == '256Mi') &&
          object.spec.containers.all(c,
            has(c.volumeMounts) && c.volumeMounts.filter(m, m.mountPath == '/tmp').size() == 1 &&
            c.volumeMounts.all(m,
              m.mountPath.startsWith('/') && !m.mountPath.contains('//') && !m.mountPath.endsWith('/') &&
              !m.mountPath.split('/').exists(part, part == '.' || part == '..')) &&
            c.volumeMounts.all(m,
              !(m.name == 'remote-ahp-tmp' || m.mountPath == '/' || m.mountPath == '/tmp' || m.mountPath.startsWith('/tmp/')) ||
              (m.name == 'remote-ahp-tmp' && m.mountPath == '/tmp' &&
                (!has(m.readOnly) || !m.readOnly) && (!has(m.subPath) || m.subPath == '') &&
                (!has(m.subPathExpr) || m.subPathExpr == '') &&
                (!has(m.mountPropagation) || m.mountPropagation == 'None'))))`,
        message: 'The agent needs a single writable 256Mi Memory emptyDir at /tmp without overlapping mounts or subpaths.'
    }
];

const validations = [...supervisorChecks, ...workloadChecks.map(validation => ({
    ...validation, expression: 'variables.supervisor || (' + validation.expression + ')'
}))];

export const admission = [
    {
        apiVersion, kind: 'ValidatingAdmissionPolicy', metadata,
        spec: {
            failurePolicy: 'Fail', variables, validations,
            matchConstraints: { namespaceSelector, resourceRules: [
                { ...rule, operations: ['CREATE', 'UPDATE'], resources: ['pods', 'pods/ephemeralcontainers'] }
            ] }
        }
    },
    {
        apiVersion, kind: 'ValidatingAdmissionPolicyBinding', metadata,
        spec: { ...binding, validationActions: ['Deny'] }
    },
    {
        apiVersion, kind: 'MutatingAdmissionPolicy', metadata,
        spec: {
            failurePolicy: 'Fail', reinvocationPolicy: 'IfNeeded',
            matchConstraints: { namespaceSelector, objectSelector: workloads, resourceRules: [rule] },
            mutations: [{ patchType: 'ApplyConfiguration', applyConfiguration: { expression: patch } }]
        }
    },
    { apiVersion, kind: 'MutatingAdmissionPolicyBinding', metadata, spec: binding }
];
