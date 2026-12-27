// Offline check of the operator's pseudonymized Blob records. A hook exchange can
// succeed even when the subsequent Foundry request fails. Check the responses separately.
import { readFileSync } from 'node:fs';

type Timing = {
    label: 'alpha' | 'beta';
    serverTime: number;
    assertionIat: number;
    assertionExp: number;
    expiresIn: number;
    extExpiresIn: number;
    after: number;
};

function timing(value: unknown): Timing {
    if (!value || typeof value !== 'object') throw Error('Invalid timing record.');
    const {label, serverTime, assertionIat, assertionExp, expiresIn, extExpiresIn, after} = value as Timing;
    // ext_expires_in describes an extended lifetime, not the normal expires_in deadline.
    if ((label !== 'alpha' && label !== 'beta') ||
        ![serverTime, assertionIat, assertionExp, expiresIn, extExpiresIn, after].every(n => Number.isSafeInteger(n) && n >= 0) ||
        assertionIat > serverTime || assertionExp <= serverTime || expiresIn === 0 ||
        after !== Math.max(assertionExp, serverTime + expiresIn)) throw Error('Invalid timing record.');
    return {label, serverTime, assertionIat, assertionExp, expiresIn, extExpiresIn, after};
}

export function verifyTiming(records: unknown) {
    if (!Array.isArray(records)) throw Error('Expected an array of timing records.');
    const rows = records.map(timing).sort((a, b) => a.serverTime - b.serverTime);
    const owners = (['alpha', 'beta'] as const).map(label => {
        const calls = rows.filter(r => r.label === label);
        if (!calls.length) return {label, calls:0, verified:false};
        // Blob listing order is immaterial. If calls tie in the first second,
        // a later call must clear the strongest bounds of every original record.
        const originals = calls.filter(r => r.serverTime === calls[0].serverTime);
        const after = Math.max(...originals.map(r => r.after));
        const iat = Math.max(...originals.map(r => r.assertionIat));
        const exp = Math.max(...originals.map(r => r.assertionExp));
        const later = calls.filter(r => r.serverTime > after && r.assertionIat > iat && r.assertionExp > exp);
        return {
            label, calls:calls.length, originalTime:calls[0].serverTime, originalIat:iat, originalExp:exp,
            after, postExpiryCalls:later.length, firstPostExpiry:later[0] ?? null, verified:later.length > 0
        };
    });
    return {evidence:'hook-token-timing-only', verified:owners.every(o => o.verified), owners};
}

if (import.meta.main) {
    try {
        if (process.argv.length !== 3) throw Error();
        const result = verifyTiming(JSON.parse(readFileSync(process.argv[2], 'utf8')));
        console.log(JSON.stringify(result, null, 2));
        if (!result.verified) process.exitCode = 2;
    } catch {
        console.error('Expected a valid operator timing export. Run node obo-timing.mts <timings.json>.');
        process.exitCode = 1;
    }
}
