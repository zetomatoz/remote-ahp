// Diagnostic for VS Code 1.151.0 and AHP 1.2.0. Run only in the disposable child.
// Uses the VS Code Agent Host itself. No desktop or local model bridge participates.
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const account = process.argv[2];
assert.match(account, /^[a-z][a-z0-9]{2,40}$/);
const port = Number(fs.readFileSync('host.log', 'utf8').match(/ws:\/\/localhost:(\d+)/)[1]);
const token = fs.readFileSync('trial-token', 'utf8').trim();
const ws = new WebSocket('ws://127.0.0.1:' + port + '?tkn=' + encodeURIComponent(token));
const root = 'ahp-root://';
const turnId = crypto.randomUUID();
const pending = new Map();
let requestId = 0, clientSeq = 0, toolId, chat, completed = false, confirmed = false;

function request(method, params) {
    return new Promise((resolve, reject) => {
        const id = ++requestId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
}

function dispatch(channel, action) {
    const params = { channel, action, clientSeq: ++clientSeq };
    ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'dispatchAction', params }));
}

async function state(channel) {
    const r = await request('subscribe', { channel });
    return r.snapshot?.state || r.state || r;
}

function fail() {
    console.error('Agent Host probe failed. Check server version, task assignment and egress decisions.');
    process.exit(1);
}

ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const call = pending.get(message.id);
    if (call) {
        pending.delete(message.id);
        return message.error ? call.reject(new Error('Request failed')) : call.resolve(message.result);
    }
    const p = message.params, a = p?.action;
    if (!a || !chat || p.channel !== chat || a.turnId !== turnId) return;
    if (a.type === 'chat/toolCallStart') {
        if (toolId || a.toolName !== 'aca-session_stamp') return fail();
        toolId = a.toolCallId;
    }
    if (a.type === 'chat/toolCallReady' && a.confirmationTitle) {
        if (confirmed || !toolId || a.toolCallId !== toolId) return fail();
        confirmed = true;
        dispatch(chat, { type: 'chat/toolCallConfirmed', turnId, toolCallId: toolId,
                         approved: true, confirmed: 'setting' });
    }
    if (a.type === 'chat/error' || a.type === 'chat/turnCancelled') return fail();
    if (a.type === 'chat/turnComplete') completed = true;
};

async function run() {
    const hello = await request('initialize', {
        channel: root, protocolVersions: ['1.2.0'], clientId: 'aca-' + crypto.randomUUID()
    });
    assert.equal(hello.protocolVersion, '1.2.0');
    const provider = 'copilotcli';
    const source = 'vscode.byok/copilotcli/customendpoint/ACA%20Foundry';
    const endpoint = { type: 'openai', wireApi: 'responses',
                       baseUrl: 'https://' + account + '.services.ai.azure.com/openai/v1' };
    const definition = { requiresCredential: false, models: [
        { id: 'gpt-5-nano', name: 'ACA private nano', endpoint, toolCalling: true,
          maxInputTokens: 120000, maxOutputTokens: 4096 }
    ] };
    const initial = await state(root);
    assert.equal(initial.modelSources?.length || 0, 0);
    dispatch(root, { type: 'root/modelSourceRegisterRequested', modelSourceId: source,
        provider, displayName: 'ACA Foundry', retention: 'contributingClient',
        registration: { format: 'code.visualstudio.com/byok-endpoints@1', definition } });
    await delay(2000);
    const registered = await state(root);
    assert.equal(registered.modelSources[0].id, source);
    const models = registered.agents.find(a => a.provider === provider).models;
    assert.equal(models.length, 1);
    assert.match(models[0].id, /^modelsource~[a-f0-9]+\/gpt-5-nano$/);
    const model = { id: models[0].id };
    const session = 'ahp-session:/' + crypto.randomUUID();
    await request('createSession', { channel: session, provider, config: { isolation: 'folder' },
                                     workingDirectories: ['file:///workspace'] });
    chat = (await state(session)).defaultChat;
    assert.ok(chat);
    await state(chat);
    const text = 'Use only the session_stamp MCP tool from aca exactly once. Return its exact text. ' +
                 'No shell, files or other tools. If unavailable return MISSING.';
    dispatch(chat, { type: 'chat/turnStarted', turnId, startedAt: new Date().toISOString(),
                     message: { text, origin: { kind: 'user' }, model } });
    while (!completed) await delay(250);
    const parts = (await state(chat)).turns.at(-1).responseParts;
    assert.ok(toolId && parts.some(p => p.toolCall?.status === 'completed'));
    const expected = 'ACA-' + os.hostname();
    assert.equal(parts.at(-1).content.trim(), expected);
    console.log('PASS remote Copilot Agent Host, gpt-5-nano, session_stamp', expected);
    process.exit(0);
}

ws.onclose = ws.onerror = fail;
setTimeout(fail, 120000);
ws.onopen = () => run().catch(fail);
