import { request } from 'node:https';
import { readFileSync } from 'node:fs';
import type { Store, Fleet } from './fleet.mts';

export const bindingPath = (key: string) => '/api/v1/namespaces/ahp-access-' + key + '/configmaps/binding';
export const test = (path: string, value: string) => ({ op: 'test', path, value });
export const add = (path: string, value: unknown) => ({ op: 'add', path, value });
export const read = (path: string) => readFileSync(path, 'utf8');
export function kube(path: string, patch?: object[]): Promise<any> {
    return new Promise((resolve, reject) => {
        const req = request({
            hostname: 'kubernetes.default.svc', path, method: patch ? 'PATCH' : 'GET',
            signal: AbortSignal.timeout(12000), ca: read('/api/ca.crt'), headers: {
                Authorization: 'Bearer ' + read('/api/token').trim(), 'Content-Type': 'application/json-patch+json'
            }
        }, res => {
            const chunks: Buffer[] = [];
            res.on('data', c => chunks.push(c)).on('error', reject).on('end', () => {
                if (res.statusCode !== 200) return reject(Object.assign(Error('Control plane request failed'), { code: res.statusCode }));
                try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(Error()); }
            });
        });
        req.on('error', reject);
        req.end(patch ? JSON.stringify(patch) : undefined);
    });
}
export function store(config: Fleet): Store {
    const path = '/api/v1/namespaces/ahp-fleet/configmaps/claims';
    return {
        async read() {
            const { metadata, data = {} } = await kube(path);
            return { version: metadata.resourceVersion, uid: metadata.uid, data };
        },
        async reserve(version, c) {
            const current = await kube(path);
            if (current.metadata.resourceVersion !== version || current.data?.[c.owner]) return false;
            try {
                await kube(path, [test('/metadata/uid', config.claimsUid), test('/metadata/resourceVersion', version),
                add('/data', { ...current.data, [c.owner]: JSON.stringify(c) })]);
                return true;
            } catch (e: any) {
                if (e.code === 409 || e.code === 422) return false;
                throw e;
            }
        }
    };
}
