import { strict as assert } from 'node:assert';
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { assignment } from '../../packages/aca-provisioning/dist/policy.js';
import { call, developer, guid } from './user.mts';

const [action, target] = process.argv.slice(2);
if (action === 'remove') {
    assert(guid.test(target));
    await call('/' + target, 'DELETE', [204]);
    await pause(3000);
    await call('/' + target, 'GET', [404]);
    console.log('APIM deleted workspace and confirmed absence', target);
} else {
    assert.equal(action, 'create');
    const {
        data: { id }
    } = await call('', 'POST', [201]);
    assert(guid.test(id));
    console.log('Workspace', id);
    const path = '/' + id;
    async function waitFor(check: () => Promise<boolean>) {
        for (let i = 0; i < 60; i++) {
            if (await check()) return;
            await pause(2500);
        }
        throw Error('Pilot timed out. Check the recorded workspace ID.');
    }
    await waitFor(async () => (await call(path, 'GET', [200])).data.state === 'Running');
    const key = randomBytes(32).toString('hex');
    const verifier = createHash('sha256').update(key).digest('hex');
    await call(path + '/start', 'POST', [400]);
    await call(path + '/start', 'POST', [202], verifier);
    console.log('Agent Host startup accepted with verifier only');
    let destination;
    await waitFor(async () => {
        const r = await call(path + '/activate', 'POST', [409, 200]);
        if (r.status === 409) return false;
        destination = assignment(id, r.data.ports, developer, { network: 'public' }, 'eastus2');
        assert.equal(destination.host, id + '--8080.eastus2.adcproxy.io');
        return true;
    });
    console.log('Verified Entra ingress and owner. Starting VS Code.');
    await pause(5000);
    const editor = spawnSync(process.execPath, [fileURLToPath(new URL('editor.cjs', import.meta.url))], {
        input: JSON.stringify({ assignment: destination, key }),
        stdio: ['pipe', 'inherit', 'inherit'],
        timeout: 420000
    });
    assert.equal(
        editor.status,
        0,
        'Desktop validation did not finish. Remove the reported workspace before trying again.'
    );
    console.log('Verified VS Code reconnect', id);
}
