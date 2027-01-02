import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Writer } from 'protobufjs';
import { decodeTraces } from './traces.mts';

const sandbox = '00000000-1111-2222-3333-444444444444';
const start = '1782000000123456789', end = '1782000001123456789';
const source = 'openshell.telemetry.source', id = 'openshell.sandbox.id';
const input = 'gen_ai.usage.input_tokens', output = 'gen_ai.usage.output_tokens';
type Fields = [string, string | number][];
const trusted: Fields = [[id, sandbox], [source, 'agent']];

// Construct independent wire fixtures. Exercise int64, string and double AnyValue encodings.
function attributes(w: Writer, tag: number, fields: Fields) {
    for (const [key, value] of fields) {
        w.uint32(tag).fork().uint32(10).string(key).uint32(18).fork();
        if (typeof value === 'string') w.uint32(10).string(value);
        else if (Number.isInteger(value)) w.uint32(24).int64(value);
        else w.uint32(33).double(value);
        w.ldelim().ldelim();
    }
}

function batch(fields: Fields, resource = trusted, traceBytes = 16) {
    const w = Writer.create().uint32(10).fork().uint32(10).fork();
    attributes(w, 10, resource);
    w.ldelim().uint32(18).fork();
    for (const [i, name] of ['invoke_agent internal', 'chat internal', 'execute_tool internal'].entries()) {
        w.uint32(18).fork().uint32(10).bytes(Buffer.alloc(traceBytes, 1)).uint32(18).bytes(Buffer.alloc(8, i + 1));
        if (i !== 0) w.uint32(34).bytes(Buffer.alloc(8, 1));
        w.uint32(42).string(name).uint32(57).fixed64(start).uint32(65).fixed64(end);
        attributes(w, 74, i === 1 ? fields : [[input, 900], [output, 800]]);
        w.ldelim();
    }
    return w.ldelim().ldelim().finish();
}

test('relay resource IDs, chat usage and parent usage survive projection with trace links and nanoseconds', () => {
    const spans = decodeTraces(batch([
        [id, '99999999-9999-9999-9999-999999999999'], [source, 'internal'],
        ['gen_ai.request.model', 'gpt-5-mini'], ['gen_ai.operation.name', 'chat'],
        ['gen_ai.input.messages', 'internal'], [input, 0], [output, '22']
    ]));
    assert.deepEqual(spans.map(s => [s.operation, s.input, s.output]), [
        ['invoke_agent', 900, 800], ['chat', 0, 22], ['execute_tool', null, null]
    ]);
    assert.deepEqual(spans[1], {
        sandboxId: sandbox, source: 'agent', traceId: '01'.repeat(16), spanId: '02'.repeat(8),
        parentSpanId: '01'.repeat(8), startTimeUnixNano: start, endTimeUnixNano: end,
        operation: 'chat', model: 'gpt-5-mini', input: 0, output: 22
    });
    assert.equal(spans[0].parentSpanId, null);
    assert.ok(!JSON.stringify(spans).includes('internal'));
});

test('missing, malformed and unsafe token counts are unknown, arbitrary model text stays private', () => {
    for (const value of [undefined, -1, 4.1, '9007199254740992', '123x', '']) {
        const fields: Fields = [['gen_ai.request.model', 'gpt-5-internal']];
        if (value !== undefined) fields.push([input, value]);
        const chat = decodeTraces(batch(fields))[1];
        assert.deepEqual([chat.input, chat.output, chat.model], [null, null, null]);
    }
});

test('skip infrastructure traces and reject invalid or ambiguous attribution without diagnostics', () => {
    assert.deepEqual(decodeTraces(batch(trusted, [[id, sandbox], [source, 'supervisor']])), []);
    for (const payload of [
        batch([], [[source, 'agent']]), batch([], [...trusted, [id, 'internal']]),
        batch([[input, 'internal'], [input, 11]]), batch([], trusted, 4), batch([]).slice(0, -1)
    ]) assert.throws(() => decodeTraces(payload), { message: 'Invalid OTLP trace payload' });
});
