import { isDeepStrictEqual } from 'node:util';
import type { Creation } from './logs.mts';
import type { SafeSpan } from './traces.mts';

// Input is the two sanitized OTLP streams, in any delivery order. Provisioning binds
// one owner for the lifetime of each sandbox UUID on a single gateway.
export function attributeUsage(creations: Creation[], spans: SafeSpan[]) {
    const events = new Map<string, Creation | null>();
    for (const event of creations) {
        const key = event.body.resources[0].uid;
        const previous = events.get(key);
        events.set(key, previous === undefined || isDeepStrictEqual(previous, event) ? event : null);
    }
    const calls = new Map<string, SafeSpan>();
    for (const span of spans) {
        if (span.source !== 'agent' || span.operation !== 'chat') continue;
        const key = [span.sandboxId, span.traceId, span.spanId].join('/');
        if (calls.has(key) && !isDeepStrictEqual(calls.get(key), span)) throw Error('Conflicting chat spans');
        calls.set(key, span);
    }
    return Array.from(calls.values(), span => {
        const event = events.get(span.sandboxId);
        const valid = event && BigInt(event.timeUnixNano) <= BigInt(span.startTimeUnixNano);
        const sandbox = valid ? event.body.resources[0] : null;
        const tags = sandbox?.tags.filter(t => t.name === 'owner-id');
        return {
            sandboxId: span.sandboxId, name: sandbox?.name ?? null,
            owner: tags?.length === 1 ? tags[0].value : null,
            eventId: valid ? event.body.metadata.uid : null,
            traceId: span.traceId, spanId: span.spanId, model: span.model, input: span.input, output: span.output
        };
    });
}
