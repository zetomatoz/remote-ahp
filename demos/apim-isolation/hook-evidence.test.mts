import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyEvidence } from './hook-evidence.mts';

function sample(t: TestContext, kind = 'synthetic') {
    const directory = mkdtempSync(join(tmpdir(), 'ahp-evidence-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const developerOid = randomUUID(),
        id = randomUUID(),
        client = randomUUID();
    const commit = 'a'.repeat(40),
        pushed = 'b'.repeat(40);
    const fixture = {
        developerOid,
        id,
        host: id + '--8080.eastus2.adcproxy.io',
        commit,
        pushed: null,
        branch: 'main',
        path: '/synthetic/team/_git/pilot'
    };
    const synthetic = kind === 'synthetic';
    const first = { issuedAt: 100, expiresAt: 400, seenAt: 150, differentFromFirst: false, ownerMatch: true };
    const auth = {
        kind,
        first,
        last: { ...first },
        refs: { ...first },
        upload: { ...first },
        receive: null,
        now: 155,
        denied: 2,
        expired: 0,
        oauthDenied: 0,
        firstExpired: false,
        waitSeconds: 245,
        renewedAfterExpiry: false,
        exchanges: synthetic ? 1 : 0,
        refreshes: 0,
        issued: synthetic ? { issuedAt: 100, expiresAt: 400 } : null
    };
    const before = { ...fixture, auth, requests: { refs: 1, upload: 1, receive: 0 } };
    const expired = structuredClone(before);
    Object.assign(expired.auth, { now: 405, firstExpired: true, waitSeconds: 0 });
    const upload = {
        ...first,
        issuedAt: synthetic ? 406 : 106,
        expiresAt: synthetic ? 706 : 3900,
        seenAt: 407,
        differentFromFirst: true
    };
    const receive = { ...upload, seenAt: 410 };
    const after = {
        ...fixture,
        pushed,
        requests: { refs: 4, upload: 2, receive: 1 },
        auth: {
            ...expired.auth,
            now: 415,
            refs: { ...receive },
            last: { ...receive },
            upload,
            receive,
            renewedAfterExpiry: true,
            refreshes: synthetic ? 1 : 0,
            issued: synthetic ? { issuedAt: 406, expiresAt: 706 } : null
        }
    };
    const pull = { op: 'pull', id: client, commit };
    const push = { op: 'push', id: client, commit: pushed, pushed };
    function save() {
        for (const [k, v] of Object.entries({ before, expired, pull, push, after })) {
            writeFileSync(join(directory, k + '.json'), JSON.stringify(v));
        }
        return directory;
    }
    return { save, before, expired, pull, push, after };
}
test('one synthetic exchange and a later refresh prove both Git operations', (t) => {
    const { save, before, after } = sample(t);
    const report = verifyEvidence(save(), before.developerOid);
    assert.equal(report.exchanges, 1);
    assert.equal(report.refreshesAfterWait, 1);
    assert.equal(report.main, before.commit);
    assert.equal(report.pushed, after.pushed);
    assert(!JSON.stringify(report).includes(before.developerOid));
    assert.throws(() => verifyEvidence(save(), randomUUID()));
});
test('signed Entra observations allow backdated iat and do not claim a refresh grant count', (t) => {
    const { save, after } = sample(t, 'entra');
    const report = verifyEvidence(save());
    assert(report.pullAt > report.previousExpiry && after.auth.upload.issuedAt < report.previousExpiry);
    assert.equal(report.refreshesAfterWait, undefined);
    after.auth.receive.ownerMatch = false;
    assert.throws(() => verifyEvidence(save()));
});
test('rejects activity during the wait, mismatched clients, stale grants and unrelated Git refs', (t) => {
    const change: Array<(s: ReturnType<typeof sample>) => void> = [
        (s) => s.expired.requests.upload++,
        (s) => s.expired.auth.denied++,
        (s) => s.expired.auth.refreshes++,
        (s) => s.expired.auth.oauthDenied++,
        (s) => s.expired.auth.issued!.expiresAt++,
        (s) => s.after.auth.exchanges++,
        (s) => s.after.auth.refreshes--,
        (s) => (s.after.auth.upload.differentFromFirst = false),
        (s) => (s.after.auth.receive.differentFromFirst = false),
        (s) => (s.after.auth.upload.seenAt = 400),
        (s) => (s.after.auth.receive.expiresAt = 410),
        (s) => s.after.requests.receive++,
        (s) => (s.after.developerOid = randomUUID()),
        (s) => (s.pull.id = randomUUID()),
        (s) => (s.pull.commit = s.after.pushed),
        (s) => (s.push.pushed = s.after.commit),
        (s) => (s.after.pushed = s.after.commit)
    ];
    for (const alter of change) {
        const s = sample(t);
        alter(s);
        assert.throws(() => verifyEvidence(s.save()), String(alter));
    }
});
test('a second outstanding token requires a longer wait than the first', (t) => {
    const { save, before, expired } = sample(t);
    for (const s of [before, expired]) {
        s.auth.issued = { issuedAt: 145, expiresAt: 445 };
        s.auth.refreshes++;
    }
    assert.throws(() => verifyEvidence(save()), /bracket expiry/);
});
test('CLI never echoes invalid operator input', (t) => {
    const dir = sample(t).save();
    const sentinel = randomUUID();
    writeFileSync(join(dir, 'push.json'), sentinel);
    const file = fileURLToPath(new URL('hook-evidence.mts', import.meta.url));
    const result = spawnSync(process.execPath, [file, dir], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /malformed push.json/);
    assert(!(result.stdout + result.stderr).includes(sentinel));
});

test('the post-push remote check cannot supply the pull timestamp', (t) => {
    const { save, after } = sample(t, 'entra');
    const pulled = structuredClone(after);
    Object.assign(pulled, { pushed: null });
    pulled.requests.receive = 0;
    Object.assign(pulled.auth, {
        receive: null,
        refs: pulled.auth.upload,
        last: pulled.auth.upload,
        now: 409
    });
    after.auth.upload.seenAt = 411;
    after.auth.last = { ...after.auth.upload };
    const dir = save();
    assert.throws(() => verifyEvidence(dir));
    writeFileSync(join(dir, 'pulled.json'), JSON.stringify(pulled));
    assert.equal(verifyEvidence(dir).pullAt, 407);
    pulled.auth.upload.differentFromFirst = false;
    writeFileSync(join(dir, 'pulled.json'), JSON.stringify(pulled));
    assert.throws(() => verifyEvidence(dir));
});
