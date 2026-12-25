// Offline check of the five operator snapshots. Output only validated times,
// counts and Git object IDs. Never print the source documents on an error.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

type Event = {
    issuedAt: number;
    expiresAt: number;
    seenAt: number;
    ownerMatch: boolean;
    differentFromFirst: boolean;
};
type Snapshot = {
    id: string;
    host: string;
    developerOid: string;
    path: string;
    branch: string;
    commit: string;
    pushed: string | null;
    requests: { refs: number; upload: number; receive: number };
    auth: {
        kind: 'synthetic' | 'entra';
        now: number;
        issued: Pick<Event, 'issuedAt' | 'expiresAt'> | null;
        exchanges: number;
        refreshes: number;
        oauthDenied: number;
        denied: number;
        expired: number;
        first: Event;
        last: Event;
        upload: Event;
        refs: Event;
        receive: Event | null;
        firstExpired: boolean;
        waitSeconds: number;
        renewedAfterExpiry: boolean;
    };
};
type Result = { id: string; op: string; commit: string; pushed?: string };
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
class EvidenceError extends Error {}
function check(ok: unknown, message: string): asserts ok {
    if (!ok) throw new EvidenceError(message);
}
function validate(s: Snapshot) {
    const a = s.auth;
    check(
        typeof s.id === 'string' &&
            guid.test(s.id) &&
            s.host === s.id + '--8080.eastus2.adcproxy.io' &&
            typeof s.developerOid === 'string' &&
            guid.test(s.developerOid) &&
            s.branch === 'main' &&
            s.path === '/synthetic/team/_git/pilot' &&
            sha(s.commit),
        'Unexpected fixture or branch.'
    );
    check(
        [
            s.requests.refs,
            s.requests.upload,
            s.requests.receive,
            a.now,
            a.denied,
            a.expired,
            a.oauthDenied,
            a.exchanges,
            a.refreshes
        ].every(count),
        'Invalid counters or timestamp.'
    );
    check(
        a.first.differentFromFirst === false &&
            a.firstExpired === a.now >= a.first.expiresAt &&
            a.first.seenAt <= a.last.seenAt &&
            s.requests.refs > 0 &&
            s.requests.upload > 0,
        'Missing initial Git access.'
    );
    for (const e of [a.first, a.last, a.refs, a.upload, ...(a.receive ? [a.receive] : [])]) {
        check(
            [e.issuedAt, e.seenAt, e.expiresAt].every(count) &&
                e.ownerMatch === true &&
                e.issuedAt <= e.seenAt &&
                e.seenAt < e.expiresAt &&
                a.first.seenAt <= e.seenAt &&
                e.seenAt <= a.last.seenAt &&
                e.seenAt <= a.now,
            'Invalid owner or access interval.'
        );
        if (a.kind === 'synthetic')
            check(e.expiresAt - e.issuedAt === 300, 'Unexpected test token lifetime.');
    }
    if (a.kind === 'synthetic') {
        check(
            a.exchanges === 1 &&
                a.issued &&
                count(a.issued.issuedAt) &&
                count(a.issued.expiresAt) &&
                a.issued.issuedAt <= a.now &&
                a.issued.expiresAt === a.issued.issuedAt + 300 &&
                a.issued.expiresAt >= a.last.expiresAt,
            'Missing synthetic issuer evidence.'
        );
    } else {
        check(
            a.kind === 'entra' && a.issued === null && a.exchanges === 0 && a.refreshes === 0,
            'Unexpected issuer evidence for Entra.'
        );
    }
}
export function verifyEvidence(directory: string, expectedOwner?: string) {
    const read = (name: string) => {
        try {
            return JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8'));
        } catch {
            throw new EvidenceError('Missing or malformed ' + name + '.json.');
        }
    };
    const before: Snapshot = read('before'),
        expired: Snapshot = read('expired'),
        after: Snapshot = read('after');
    const pull: Result = read('pull'),
        push: Result = read('push');
    for (const snapshot of [before, expired, after]) {
        validate(snapshot);
        check(
            snapshot.id === before.id &&
                snapshot.developerOid === before.developerOid &&
                (expectedOwner === undefined || snapshot.developerOid === expectedOwner) &&
                snapshot.auth.kind === before.auth.kind &&
                isDeepStrictEqual(snapshot.auth.first, before.auth.first),
            'Fixture, developer or original grant changed.'
        );
    }
    const original = before.auth,
        checkpoint = expired.auth,
        final = after.auth;
    const unchanged = ({ now, firstExpired, waitSeconds, ...rest }: Snapshot['auth']) => rest;
    check(
        isDeepStrictEqual(before.requests, expired.requests) &&
            isDeepStrictEqual(unchanged(original), unchanged(checkpoint)),
        'Git or issuer activity during the wait.'
    );
    const oldExpiry = Math.max(
        original.first.expiresAt,
        original.last.expiresAt,
        original.refs.expiresAt,
        original.upload.expiresAt,
        original.issued?.expiresAt ?? 0
    );
    check(
        original.now < oldExpiry &&
            checkpoint.now >= oldExpiry &&
            checkpoint.firstExpired &&
            !original.receive &&
            !checkpoint.receive &&
            before.requests.receive === 0,
        'The snapshots do not bracket expiry before the first push.'
    );
    check(
        typeof pull.id === 'string' &&
            guid.test(pull.id) &&
            pull.id === push.id &&
            pull.id !== before.id &&
            pull.op === 'pull' &&
            push.op === 'push',
        'Unexpected Git client or operation.'
    );
    check(
        before.commit === expired.commit &&
            expired.commit === after.commit &&
            pull.commit === after.commit &&
            before.pushed === null &&
            expired.pushed === null &&
            sha(push.commit) &&
            push.commit !== after.commit &&
            push.pushed === push.commit &&
            push.commit === after.pushed,
        'Client and remote Git references disagree.'
    );
    // The push command ends with ls-remote, which can itself perform upload-pack.
    // Capture the successful pull separately so this later read cannot stand in for it.
    const pulled: Snapshot = existsSync(join(directory, 'pulled.json')) ? read('pulled') : after;
    if (pulled !== after) {
        validate(pulled);
        check(
            pulled.id === before.id &&
                pulled.developerOid === before.developerOid &&
                pulled.auth.kind === original.kind &&
                isDeepStrictEqual(pulled.auth.first, original.first) &&
                !pulled.pushed &&
                !pulled.auth.receive &&
                pulled.requests.receive === 0 &&
                pulled.commit === before.commit &&
                pulled.auth.now <= final.now &&
                pulled.requests.upload <= after.requests.upload,
            'Unexpected state immediately after pull.'
        );
    }
    const upload = pulled.auth.upload;
    check(
        pulled.requests.upload > expired.requests.upload &&
            after.requests.receive === 1 &&
            after.requests.refs > expired.requests.refs &&
            final.receive &&
            final.renewedAfterExpiry === true &&
            upload.seenAt <= final.receive.seenAt,
        'Missing pull or push on the remote.'
    );
    for (const op of [upload, final.receive]) {
        // Entra can backdate iat. Prove use after expiry from the verifier's
        // clock and the signed lifetime, without comparing iat to oldExpiry.
        check(
            op.differentFromFirst === true && op.seenAt > oldExpiry && op.seenAt >= checkpoint.now,
            'Git did not use a changed bearer after expiry.'
        );
        if (final.kind === 'synthetic') {
            check(
                op.issuedAt >= checkpoint.now && op.expiresAt <= final.issued!.expiresAt,
                'Synthetic bearer was issued outside the renewal interval.'
            );
        }
    }
    if (final.kind === 'synthetic') {
        check(final.refreshes > checkpoint.refreshes, 'No refresh grant observed after expiry.');
    }
    return {
        issuer: final.kind,
        ownerMatch: true,
        changedBearerAfterExpiry: true,
        previousExpiry: oldExpiry,
        checkedAt: checkpoint.now,
        pullAt: upload.seenAt,
        pushAt: final.receive.seenAt,
        pullExpiry: upload.expiresAt,
        pushExpiry: final.receive.expiresAt,
        main: after.commit,
        pushed: push.commit,
        ...(final.kind === 'synthetic'
            ? { exchanges: final.exchanges, refreshesAfterWait: final.refreshes - checkpoint.refreshes }
            : {})
    };
}

if (import.meta.main) {
    try {
        const [, , dir, owner] = process.argv;
        check(dir && process.argv.length <= 4, 'Usage: hook-evidence.mts <dir> [expected-owner-oid]');
        console.log(JSON.stringify(verifyEvidence(dir, owner)));
    } catch (error) {
        console.error(error instanceof EvidenceError ? error.message : 'Invalid evidence shape.');
        process.exitCode = 1;
    }
}
