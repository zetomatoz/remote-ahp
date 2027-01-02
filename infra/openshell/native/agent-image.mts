// Prepare an isolated Docker build context from two approved artifacts. Never
// resolve an image tag, download a release, start Docker or push to a registry.
import { buildSync } from 'esbuild';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const commit = '5333c1dd678257d8b3d71cbd683e0923ad2d3d0d';
const serverHash = '63118354db8cef1454952362b5f68dfaaeb12c89d6678b0d53d703884c755a98';

export function imageRecipe(base: string) {
    if (!/^sha256:[a-f0-9]{64}$/.test(base)) throw Error('Expected a Linux amd64 Node 24 Bookworm image digest');
    const image = 'docker.io/library/node@' + base;
    const sdk = 'node_modules/@microsoft/copilot-sdk-linux-x64/prebuilds/linux-x64';
    return [
        'FROM ' + image + ' AS unpack',
        'WORKDIR /opt/remote-ahp/server',
        'COPY server.tgz /tmp/server.tgz',
        'RUN grep -qx VERSION_CODENAME=bookworm /etc/os-release && node -v | grep -q "^v24[.]" && ' +
        'test -r /usr/lib/x86_64-linux-gnu/libssl.so.3 && openssl version | grep -q "^OpenSSL 3[.]" && ' +
        'echo "' + serverHash + '  /tmp/server.tgz" | sha256sum -c - && ' +
        'tar -xzf /tmp/server.tgz --no-same-owner --strip-components=1 --exclude="*/extensions/*" && ' +
        'test -x ' + sdk + '/copilot-runtime && test -r ' + sdk + '/runtime.node && ' +
        'test -r out/vs/platform/agentHost/node/agentHostMain.js && ' +
        './node -e "if(process.arch!==\'x64\'||require(\'./product.json\').commit!==\'' + commit + '\')process.exit(1)"',
        'FROM ' + image,
        'COPY --from=unpack /opt/remote-ahp/server /opt/remote-ahp/server',
        'COPY agent-guest.cjs /opt/remote-ahp/agent-guest.cjs',
        'RUN chmod 0444 /opt/remote-ahp/agent-guest.cjs',
        'USER 1000:1000',
        'WORKDIR /sandbox',
        'ENTRYPOINT []',
        'CMD ["/bin/sh", "-ec", "mkdir -p /sandbox/home /sandbox/workspace; exec sleep infinity"]',
        ''
    ].join('\n');
}

export function bundleGuest() {
    return buildSync({
        entryPoints: [join(import.meta.dirname, 'agent-entry.mts')],
        bundle: true, platform: 'node', target: 'node24', format: 'cjs', minify: true, write: false,
        define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' }
    }).outputFiles[0].contents;
}

export async function stageAgentImage(archive: string, base: string, output: string) {
    const recipe = imageRecipe(base);
    if (!lstatSync(archive).isFile()) throw Error('Expected the approved VS Code Server archive');
    mkdirSync(output, { mode: 0o700 });
    try {
        const hash = createHash('sha256');
        await pipeline(createReadStream(archive), async function*(chunks) {
            for await (const chunk of chunks) { hash.update(chunk); yield chunk; }
        }, createWriteStream(join(output, 'server.tgz'), { flags: 'wx', mode: 0o600 }));
        if (hash.digest('hex') !== serverHash) throw Error('Unverified VS Code Server release');
        const options = { flag: 'wx', mode: 0o600 };
        writeFileSync(join(output, 'agent-guest.cjs'), bundleGuest(), options);
        writeFileSync(join(output, 'Dockerfile'), recipe, options);
    } catch (err) {
        rmSync(output, { recursive: true, force: true });
        throw err;
    }
}
