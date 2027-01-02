import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentEnvironment, productionLaunch } from './native/agent-guest.mts';
import { bundleGuest, imageRecipe, stageAgentImage } from './native/agent-image.mts';
import { placeholder } from './native/authenticate.mts';

const key = 'COPILOT_PROVIDER_API_KEY';
const handle = (name: string) => 'openshell:resolve:env:s' + randomBytes(32).toString('hex') + '_' + name;
const relay = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://192.0.0.8:4318', OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf' };

test('the guest accepts only an account, deployment and its exact stable placeholder', () => {
    const spec = productionLaunch(['demo-1']);
    assert.equal(spec.baseUrl, 'https://demo-1.openai.azure.com/openai/v1');
    assert.equal(spec.dir, '/opt/remote-ahp/server');
    assert.equal(spec.cwd, '/sandbox/workspace');
    for (const args of [[], [''], ['demo-1', 'x', 'extra'], ['demo-1', '../other'], ['demo-1', 'name?x=1'], ['a.test'], ['a/other'], ['a:8080'], ['a@b'], ['a-']])
        assert.throws(() => productionLaunch(args));
    const env = { [key]: handle(key), OPENAI_API_KEY: handle('OPENAI_API_KEY') };
    assert.ok(placeholder(env) === env[key]);
    assert.equal(spec.modelId, 'gpt-5-nano');
    assert.equal(productionLaunch(['demo-1', 'my-model']).modelId, 'my-model');
    for (const bad of [undefined, '', env.OPENAI_API_KEY, 'synthetic-bearer', handle(key) + 'x'])
        assert.throws(() => placeholder({ ...env, [key]: bad }), /^Error: Guest authentication unavailable[.]$/);
});

test('Agent Host gets the stock relay and private AHP connection, dropping inherited credentials and content capture', () => {
    const spec = productionLaunch(['demo-1']);
    const token = randomBytes(32).toString('hex');
    const env = agentEnvironment(spec, token, {
        ...relay, [key]: handle(key), OPENAI_API_KEY: 'synthetic', GITHUB_TOKEN: 'synthetic',
        OTEL_EXPORTER_OTLP_HEADERS: 'secret=synthetic', OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: 'SPAN_ONLY',
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://other.invalid', COPILOT_OTEL_CAPTURE_IDENTITY: 'true',
        NODE_OPTIONS: '--inspect', LD_LIBRARY_PATH: '/untrusted', NODE_TLS_REJECT_UNAUTHORIZED: '0'
    });
    assert.ok(env.VSCODE_AGENT_HOST_CONNECTION_TOKEN === token);
    assert.equal(env.VSCODE_AGENT_HOST_AHP_JSONL_LOGGING, 'false');
    assert.equal(env.VSCODE_AGENT_HOST_HOST, '127.0.0.1');
    assert.equal(env.OTEL_EXPORTER_OTLP_ENDPOINT, relay.OTEL_EXPORTER_OTLP_ENDPOINT);
    assert.equal(env.OTEL_EXPORTER_OTLP_PROTOCOL, 'http/protobuf');
    assert.equal(env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT, 'NO_CONTENT');
    assert.equal(env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT, 'false');
    assert.equal(env.COPILOT_OTEL_CAPTURE_IDENTITY, 'false');
    for (const name of [key, 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'OTEL_EXPORTER_OTLP_HEADERS',
        'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'NODE_OPTIONS', 'LD_LIBRARY_PATH', 'NODE_TLS_REJECT_UNAUTHORIZED'])
        assert.equal(name in env, false);
    assert.throws(() => agentEnvironment(spec, 'bad', relay));
    for (const bad of [{}, { ...relay, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json' },
    { ...relay, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://other.invalid' }])
        assert.throws(() => agentEnvironment(spec, token, bad));
});

test('the production bundle is self-contained and the image stage rejects wrong archives or occupied directories', async t => {
    const root = mkdtempSync(join(tmpdir(), 'ahp-image-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const digest = 'sha256:' + 'a'.repeat(64);
    const recipe = imageRecipe(digest);
    assert.throws(() => imageRecipe('node:latest'));
    assert.match(recipe, /libssl[.]so[.]3 && openssl version/);
    assert.match(recipe, /linux-x64\/copilot-runtime/);
    assert.doesNotMatch(recipe, /COPY --chmod/);
    assert.match(recipe, /RUN chmod 0444/);
    assert.match(recipe, /USER 1000:1000/);
    assert.match(recipe, /sha256sum -c/);
    const path = join(root, 'agent-guest.cjs');
    writeFileSync(path, bundleGuest());
    const result = spawnSync(process.execPath, [path, 'invalid.example'], {
        cwd: root, env: {}, input: 'synthetic-link-secret', timeout: 5000
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout.length + result.stderr.length, 0);
    await assert.rejects(stageAgentImage(path, digest, root), { code: 'EEXIST' });
    await assert.rejects(stageAgentImage(path, digest, join(root, 'staged')), /Unverified/);
    assert.deepEqual(readdirSync(root), ['agent-guest.cjs']);
});
