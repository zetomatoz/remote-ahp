import type { SandboxExecSession, SandboxesOperations } from '@azure/containerapps-sandbox';
import { azureRepository, validateCheckout, type AzureReposToken, type Checkout } from './git.js';
import { check } from './validation.js';

// Git v0 may first negotiate the shallow boundary, then repeat the request with "done".
// Refuse other wants, haves, protocol extensions, deep history and arbitrary request bodies.
function uploadRequest(line: string, commit: string) {
    const bytes = Buffer.from(line, 'base64');
    const text = bytes.toString('latin1');
    const match = /^([a-f0-9]{4})(want ([a-f0-9]{40})(?: [\w=./_-]+)*\n)(?:000cdeepen 1|000ddeepen 1\n)0000(0009done\n)?$/.exec(text);
    check(match && match[3] === commit && parseInt(match[1], 16) === match[2].length + 4 &&
        match[0].length === bytes.length && bytes.toString('base64') === line);
    return { bytes, done: !!match[4] };
}

// Bind both smart HTTP operations to the single approved origin and commit. Only
// bounded response data goes back to Git, never HTTP headers or error pages.
export async function transfer(session: SandboxExecSession, checkout: Checkout, token: string, signal: AbortSignal) {
    validateCheckout(checkout);
    check(azureRepository(checkout.git) && token && !/\s/.test(token));
    let pending = '', calls = 0, done = false;
    for (;;) {
        signal.throwIfAborted();
        const event = await session.receive();
        if (event.type === 'exitCode') {
            check(event.exitCode === 0 && done && !pending);
            return;
        }
        check(event.type === 'stdout' && event.data.length + pending.length <= 8192 && !done);
        pending += Buffer.from(event.data).toString('latin1');
        if (!pending.endsWith('\n')) continue;
        const line = pending.slice(0, -1);
        pending = '';
        const refs = calls++ === 0;
        check(calls <= 3 && (refs ? line === 'refs' : line !== 'refs'));
        const request = refs ? undefined : uploadRequest(line, checkout.commit);
        done = !!request?.done;
        const accept = 'application/x-git-upload-pack-' + (refs ? 'advertisement' : 'result');
        const suffix = refs ? '/info/refs?service=git-upload-pack' : '/git-upload-pack';
        const reply = await fetch(checkout.git + suffix, {
            method: refs ? 'GET' : 'POST', body: request?.bytes, credentials: 'omit', redirect: 'error', signal,
            headers: { Authorization: 'Bearer ' + token, Accept: accept,
                ...(refs ? {} : { 'Content-Type': 'application/x-git-upload-pack-request' }) }
        });
        const reader = reply.body?.getReader();
        check(reader);
        try {
            check(reply.status === 200 && !reply.redirected && reply.headers.get('content-type')?.split(';')[0] === accept);
            let size = 0;
            for (;;) {
                const chunk = await reader.read();
                if (chunk.done) break;
                check((size += chunk.value.length) <= (refs ? 8 : 256) * 1024 * 1024);
                const data = Buffer.from(chunk.value);
                for (let i = 0; i < data.length; i += 48 * 1024) {
                    signal.throwIfAborted();
                    await session.sendInput(Buffer.from(data.subarray(i, i + 48 * 1024).toString('base64') + '\n'));
                }
            }
            check(size > 0);
            await session.sendInput(Buffer.from('\n'));
        } finally { await reader.cancel(); }
    }
}

export async function fetchAzureRepo(api: SandboxesOperations, id: string, checkout: Checkout, authorize: AzureReposToken,
    user: string, folder: string, signal: AbortSignal) {
    const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
    const token = await authorize(checkout.git, abortSignal);
    abortSignal.throwIfAborted();
    const session = await api.startExecSession(id, {
        command: 'docker', arguments: ['exec', '-i', '-u', user, '-w', folder, '-e', 'HOME=/home/' + user,
            'ahp-workspace', 'node', '/run/remote-ahp/checkout.mjs', checkout.commit],
        allocateTerminal: false, enableStandardInput: true
    }, { abortSignal });
    try { await transfer(session, checkout, token, abortSignal); }
    finally { await session.close(); }
}
