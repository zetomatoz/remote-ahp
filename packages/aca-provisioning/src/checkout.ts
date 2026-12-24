// Runs as the developer in the fresh container, before checkout or project commands.
// Only Git protocol data crosses stdin/stdout. No Azure credentials or upstream URLs.
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const commit = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(commit) || readdirSync('.').length) process.exit(1);
const replies = createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
let busy = false;
async function serve(req: IncomingMessage, res: ServerResponse) {
    const refs = req.method === 'GET' && req.url === '/repo/info/refs?service=git-upload-pack';
    if (busy || (!refs && (req.method !== 'POST' || req.url !== '/repo/git-upload-pack'))) throw Error();
    busy = true;
    let body = Buffer.alloc(0);
    for await (const chunk of req) {
        if (body.length + chunk.length > 4096) throw Error();
        body = Buffer.concat([body, chunk]);
    }
    process.stdout.write((refs ? 'refs' : body.toString('base64')) + '\n');
    res.writeHead(200, { 'Content-Type': 'application/x-git-upload-pack-' + (refs ? 'advertisement' : 'result') });
    for (;;) {
        const line = await replies.next();
        if (line.done) throw Error();
        if (!line.value) break;
        if (!res.write(Buffer.from(line.value, 'base64'))) await once(res, 'drain');
    }
    busy = false;
    res.end();
}

async function main() {
    execFileSync('git', ['init', '-q', '-b', 'main'], { stdio: 'ignore' });
    const server = createServer((req, res) => {
        res.on('error', () => process.exit(1));
        serve(req, res).catch(() => process.exit(1));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    await promisify(execFile)('git', ['-c', 'protocol.version=0', '-c', 'http.followRedirects=false',
        '-c', 'http.proxy=', '-c', 'credential.helper=', '-c', 'fetch.fsckObjects=true',
        'fetch', '--quiet', '--no-tags', '--depth=1', 'http://127.0.0.1:' + address.port + '/repo', commit],
        { timeout: 290_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'http' } });
    server.close();
}

// Never leave a listener when the management channel fails.
setTimeout(() => process.exit(1), 300_000).unref();
main().then(() => process.exit(0), () => process.exit(1));
