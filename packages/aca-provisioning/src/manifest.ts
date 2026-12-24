import { Ajv } from 'ajv';
import type { SandboxResources, EgressPolicy } from '@azure/containerapps-sandbox';
import { defaultDisk, type DiskImage } from './environment.js';
import { check, fields, guid } from './validation.js';
// Unmodified output of aca 1.0.0-preview.5 sandbox schema. No schema downloads at runtime.
import schema from './aca-manifest.schema.json' with { type: 'json' };

const native = new Ajv({ strict: true, ownProperties: true }).compile(schema);
const name = /^[a-z][a-z0-9-]{0,62}$/;
type Rules = NonNullable<EgressPolicy['rules']>;
type Manifest = {
    disk?: string;
    diskId?: string;
    resources?: SandboxResources;
    lifecycle?: { autoSuspendPolicy?: { enabled: boolean; interval: number; mode?: string } };
    customerVnetConnectionName?: string;
    labels?: Record<string, string>;
    egressPolicy?: EgressPolicy;
};

function packageRules(policy?: EgressPolicy): Rules {
    if (!policy) return [];
    fields(policy, ['defaultAction','trafficInspection','rules']);
    check(policy.defaultAction === 'Deny' && (policy.trafficInspection ?? 'Full') === 'Full');
    const rules = policy.rules ?? [];
    check(rules.length <= 12);
    const names = new Set<string>();
    return rules.map(({ name: label, match, action }, i) => {
        fields(match, ['host','methods','path']);
        fields(action, ['type']);
        const { host, methods, path } = match;
        const id = label ?? 'read-' + i;
        check(action?.type === 'Allow' && name.test(id) && !names.has(id) && !/^(?:repo-|foundry-|nuget-|artifacts-)/.test(id));
        names.add(id);
        check(host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) &&
            !/(^|\.)(?:localhost|local|internal|github\.com|dev\.azure\.com|services\.ai\.azure\.com)$/.test(host));
        check(methods?.length && methods.length <= 2 && new Set(methods).size === methods.length &&
            methods.every(method => method === 'GET' || method === 'HEAD'));
        if (path !== undefined) check(/^\/[\w./-]{0,255}\*?$/.test(path) && !path.includes('..'));
        // Native CLI rules have no scheme selector. Remote AHP permits HTTPS only.
        return { name: id, match: { host, methods, scheme: 'https', path }, action: { type: 'Allow' } };
    });
}

/** Apply Remote AHP's supported subset on top of the provider's native validation. */
export function resolveMachine(value: unknown = {}, legacyDisk?: DiskImage) {
    check(native(value));
    fields(value, ['disk','diskId','resources','lifecycle','customerVnetConnectionName','labels','egressPolicy']);
    const spec = value as Manifest;
    check(spec.disk === undefined || /^[a-z0-9][a-z0-9.-]{0,62}$/.test(spec.disk));
    check(spec.diskId === undefined || guid.test(spec.diskId) && spec.disk === undefined);
    const disk = spec.diskId ? { id: spec.diskId } : spec.disk ? { name: spec.disk } : legacyDisk ?? defaultDisk;
    if (legacyDisk) check('name' in disk ? 'name' in legacyDisk && disk.name === legacyDisk.name :
        'id' in legacyDisk && disk.id === legacyDisk.id);
    const resources = spec.resources ?? { cpu: '2000m', memory: '4096Mi' };
    fields(resources, ['cpu','memory','disk']);
    check(/^[1-9]\d{2,4}m$/.test(resources.cpu) && Number.parseInt(resources.cpu) <= 16000);
    check(/^[1-9]\d{2,4}Mi$/.test(resources.memory) && Number.parseInt(resources.memory) <= 65536);
    if (resources.disk !== undefined) check(/^[1-9]\d{0,2}Gi$/.test(resources.disk) && Number.parseInt(resources.disk) <= 256);
    if (spec.lifecycle) fields(spec.lifecycle, ['autoSuspendPolicy']);
    const idle = spec.lifecycle?.autoSuspendPolicy;
    if (idle) {
        fields(idle, ['enabled','interval','mode']);
        check(idle.enabled && (idle.mode ?? 'Disk') === 'Disk' && idle.interval >= 60 && idle.interval <= 3600);
    }
    const labels = spec.labels ?? {};
    check(Object.keys(labels).length <= 10);
    for (const [key, text] of Object.entries(labels)) {
        check(name.test(key) && !key.startsWith('remote-ahp') && /^[\w.-]{1,63}$/.test(text));
    }
    const vnet = spec.customerVnetConnectionName;
    check(vnet === undefined || /^[a-z0-9][a-z0-9-]{0,62}$/i.test(vnet));
    return { disk, resources, labels, vnet, interval: idle?.interval ?? 900, rules: packageRules(spec.egressPolicy) };
}
