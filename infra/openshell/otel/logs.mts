import type { UUID } from 'node:crypto';
import { parse, type Long } from 'protobufjs';

// OpenShell encodes the OCSF event as JSON in the OTLP log's string body.
// Skip all other fields on the wire, including arbitrary resource and log attributes.
const request = parse(`
    syntax = "proto3";
    message ExportLogsServiceRequest { repeated ResourceLogs resourceLogs = 1; }
    message ResourceLogs { repeated ScopeLogs scopeLogs = 2; }
    message ScopeLogs { Scope scope = 1; repeated LogRecord logRecords = 2; }
    message Scope { string name = 1; }
    message LogRecord { fixed64 timeUnixNano = 1; AnyValue body = 5; string eventName = 12; }
    message AnyValue { string stringValue = 1; }
`).root.lookupType('ExportLogsServiceRequest');

type LogRecord = { timeUnixNano: Long; body?: { stringValue: string }; eventName: string };
type Batch = { resourceLogs: { scopeLogs: { scope?: { name: string }; logRecords: LogRecord[] }[] }[] };
type Tag = { name: string; value: string };
type Resource = { type: string; uid: string; name: string; tags?: Tag[] };
type OwnerTag = { name: 'owner-id'; value: UUID };
type GatewayLog = {
    scope: { name: string }; timeUnixNano: string;
    body: {
        time: number; metadata: { uid: string; product: { name: string } };
        class_uid: number; activity_id: number; status_id: number; status_detail?: unknown;
        api: { operation: string }; resources: Resource[];
    };
};
export type Creation = {
    scope: { name: 'openshell.ocsf' }; timeUnixNano: string;
    body: {
        time: number; metadata: { uid: string; product: { name: 'OpenShell Gateway' } };
        class_uid: 6003; activity_id: 1; status_id: 1; api: { operation: 'CreateSandbox' };
        resources: [{ type: 'sandbox'; uid: string; name: string; tags: OwnerTag[] }];
    };
};

const uuid = (s: unknown): s is UUID => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);

// Apply the same field allowlist to wire records and projected events replayed from the test sink.
export function projectCreation({ scope, timeUnixNano, body: event }: GatewayLog): Creation | undefined {
    if (scope.name !== 'openshell.ocsf') return;
    const { class_uid, activity_id, status_id, metadata, api, time } = event;
    if (class_uid !== 6003 || activity_id !== 1 || status_id !== 1 || event.status_detail != null ||
        api?.operation !== 'CreateSandbox' || metadata?.product?.name !== 'OpenShell Gateway') return;
    if (!uuid(metadata.uid) || !Number.isSafeInteger(time) || time <= 0 ||
        typeof timeUnixNano !== 'string' || timeUnixNano !== String(BigInt(time) * 1_000_000n)) throw Error();

    // An actor can be a shared provisioning principal. Use only the stored sandbox resource.
    const sandboxes = event.resources.filter(r => r.type === 'sandbox');
    if (sandboxes.length !== 1) throw Error();
    const { type, uid, name, tags = [] } = sandboxes[0];
    if (type !== 'sandbox' || !uuid(uid) || typeof name !== 'string' || name !== 'personal') throw Error();
    const labels = tags.filter(t => t.name === 'owner-id');
    if (labels.length > 1) throw Error();
    const value = labels[0]?.value;
    // All personal workspaces can have the same sandbox name. Only the owner OID is meaningful.
    const selected: OwnerTag[] = [];
    if (uuid(value)) selected.push({ name: 'owner-id', value });
    return {
        scope: { name: scope.name }, timeUnixNano,
        body: {
            time, metadata: { uid: metadata.uid, product: { name: metadata.product.name } },
            class_uid, activity_id, status_id, api: { operation: api.operation },
            resources: [{ type, uid, name, tags: selected }]
        }
    };
}

export function decodeLogs(bytes: Uint8Array): Creation[] {
    try {
        if (bytes.byteLength > 4 * 1024 * 1024) throw Error();
        const data = request.decode(bytes) as unknown as Batch;
        const result: Creation[] = [];
        for (const { scopeLogs } of data.resourceLogs) for (const { scope, logRecords } of scopeLogs) {
            if (scope?.name !== 'openshell.ocsf') continue;
            for (const record of logRecords) {
                if (record.eventName === 'openshell.ocsf.gap') continue;
                const event = projectCreation({
                    scope: { name: scope.name }, timeUnixNano: String(record.timeUnixNano),
                    body: JSON.parse(record.body?.stringValue ?? '')
                });
                if (event) result.push(event);
            }
        }
        return result;
    } catch { throw Error('Invalid OTLP log payload'); }
}
