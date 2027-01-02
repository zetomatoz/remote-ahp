import { parse, type Long } from 'protobufjs';

// Wire subset of OTLP ExportTraceServiceRequest. Skip event bodies, links and scope metadata.
const request = parse(`
    syntax = "proto3";
    message ExportTraceServiceRequest { repeated ResourceSpans resourceSpans = 1; }
    message ResourceSpans { Resource resource = 1; repeated ScopeSpans scopeSpans = 2; }
    message Resource { repeated KeyValue attributes = 1; }
    message ScopeSpans { repeated Span spans = 2; }
    message Span {
        bytes traceId = 1; bytes spanId = 2; bytes parentSpanId = 4; string name = 5;
        fixed64 startTimeUnixNano = 7; fixed64 endTimeUnixNano = 8; repeated KeyValue attributes = 9;
    }
    message KeyValue { string key = 1; AnyValue value = 2; }
    message AnyValue { oneof kind { string text = 1; int64 integer = 3; double decimal = 4; } }
`).root.lookupType('ExportTraceServiceRequest');

type Attribute = { key: string; value?: { kind: string; text: string; integer: Long; decimal: number } };
type Span = {
    traceId: Uint8Array; spanId: Uint8Array; parentSpanId: Uint8Array; name: string;
    startTimeUnixNano: Long; endTimeUnixNano: Long; attributes: Attribute[];
};
type Batch = { resourceSpans: { resource?: { attributes: Attribute[] }; scopeSpans: { spans: Span[] }[] }[] };
export type SafeSpan = {
    sandboxId: string; source: 'agent'; traceId: string; spanId: string; parentSpanId: string | null;
    startTimeUnixNano: string; endTimeUnixNano: string;
    operation: 'chat' | 'invoke_agent' | 'execute_tool' | 'plan' | 'other';
    model: string | null; input: number | null; output: number | null;
};

function attribute(attributes: Attribute[], key: string) {
    const items = attributes.filter(item => item.key === key);
    if (items.length > 1) throw Error();
    const v = items[0]?.value;
    if (v?.kind === 'text') return v.text;
    if (v?.kind === 'integer') return v.integer.toString();
    if (v?.kind === 'decimal') return String(v.decimal);
}

function usage(value?: string) {
    if (!value || !/^(0|[1-9]\d{0,15})$/.test(value)) return null;
    return Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function id(bytes: Uint8Array, size: number) {
    if (bytes.length !== size || !bytes.some(Boolean)) throw Error();
    return Buffer.from(bytes).toString('hex');
}

function project(sandboxId: string, span: Span, deployment?: string): SafeSpan {
    const get = (key: string) => attribute(span.attributes, key);
    const op = get('gen_ai.operation.name') ?? span.name.split(' ', 1)[0];
    const operation = op === 'chat' || op === 'invoke_agent' || op === 'execute_tool' || op === 'plan' ? op : 'other';
    const model = get('gen_ai.request.model') ?? get('gen_ai.response.model') ?? '';
    const startTimeUnixNano = String(span.startTimeUnixNano), endTimeUnixNano = String(span.endTimeUnixNano);
    if (startTimeUnixNano === '0' || BigInt(startTimeUnixNano) > BigInt(endTimeUnixNano)) throw Error();
    // Keep parent totals as evidence so we can check for double counting.
    const hasUsage = operation === 'chat' || operation === 'invoke_agent';
    return {
        sandboxId, source: 'agent', traceId: id(span.traceId, 16), spanId: id(span.spanId, 8),
        parentSpanId: span.parentSpanId.length ? id(span.parentSpanId, 8) : null,
        startTimeUnixNano, endTimeUnixNano, operation,
        model: model === deployment || /^gpt-5(?:\.\d{1,2})?(?:-(?:mini|nano|codex|pro|chat|max|latest)){0,3}(?:-\d{4}-\d{2}-\d{2})?$/.test(model) ? model : null,
        input: hasUsage ? usage(get('gen_ai.usage.input_tokens')) : null,
        output: hasUsage ? usage(get('gen_ai.usage.output_tokens')) : null
    };
}

export function decodeTraces(bytes: Uint8Array, deployment?: string): SafeSpan[] {
    try {
        if (bytes.byteLength > 4 * 1024 * 1024) throw Error();
        const data = request.decode(bytes) as unknown as Batch;
        const result: SafeSpan[] = [];
        for (const { resource, scopeSpans } of data.resourceSpans) {
            // Only the relay's resource fields label the sandbox. Counts are agent-reported.
            if (!resource || attribute(resource.attributes, 'openshell.telemetry.source') !== 'agent') continue;
            const sandboxId = attribute(resource.attributes, 'openshell.sandbox.id');
            if (!sandboxId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sandboxId)) throw Error();
            for (const { spans } of scopeSpans) for (const span of spans) result.push(project(sandboxId, span, deployment));
        }
        return result;
    } catch { throw Error('Invalid OTLP trace payload'); }
}
