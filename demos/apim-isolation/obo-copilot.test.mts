import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { archives, assets, launchCommand, stageCommand } from './obo-copilot.mts';

test('Copilot lab verifies both archives and stages offline before the first model turn', async t => {
    const bundle = await assets();
    const dir = await mkdtemp(join(tmpdir(), 'ahp-archives-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    const bad = Buffer.from('untrusted');
    const sample = Buffer.from('local archive fixture');
    const sha = createHash('sha256').update(sample).digest('hex');
    const fixture = {...bundle, cli:sha, server:sha};
    const cli = join(dir, 'cli-linux-x64.tgz');
    const server = join(dir, 'server-linux-x64.tgz');
    await writeFile(cli, bad);
    await writeFile(server, sample);
    await assert.rejects(archives(dir, fixture));
    await writeFile(cli, sample);
    await writeFile(server, bad);
    await assert.rejects(archives(dir, fixture));
    await writeFile(server, sample);
    assert.deepEqual(await archives(dir, fixture), {cli:sample, server:sample});
    const stage = stageCommand(bundle);
    assert(stage.includes(bundle.cli + '  cli.tgz') && stage.includes(bundle.server + '  server.tgz'));
    assert(stage.indexOf('sha256sum --check') < stage.indexOf('bash stage offline'));
    assert.doesNotMatch(stage, /https?:|curl |wget |node .*probe/);
});

test('Copilot lab binds to loopback and uses one unprivileged prompt without an operator identity', async () => {
    const bundle = await assets();
    const script = Buffer.from(bundle.files['probe.cjs']).toString();
    assert.doesNotThrow(() => new Script(script));
    assert.match(script, /--host 127\.0\.0\.1 --port 18080/);
    assert.match(script, /--connection-token-file \/dev\/stdin/);
    assert.doesNotMatch(script, /az account get-access-token|obo-enroll|obo-secret/);
    const launch = launchCommand(bundle, 'example');
    assert.match(launch, /mkdir \/run\/obo-copilot[\s\S]+setpriv --reuid=acadev --regid=acadev --clear-groups --no-new-privs env -i /);
    assert.equal(launch.match(/node \/opt\/ahp\/probe\.cjs/g)?.length, 1);
    assert.doesNotMatch(launch, /TOKEN=|PASSWORD=|SECRET=|--allow-all/);
    assert.throws(() => launchCommand(bundle, 'another/path'));
});
