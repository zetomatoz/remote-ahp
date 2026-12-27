// Trusted, disposable Git endpoint in its own group. Keep credentials in memory only.
// An instance accepts exactly one issuer, owner and client. The synthetic issuer
// exercises OAuth code exchange and refresh without requesting any Entra permission.
import { strict as assert } from 'node:assert';
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

import type { IncomingMessage, ServerResponse } from 'node:http';

type Grant = { issuedAt: number, expiresAt: number, validFrom?: number };
type Operation = 'refs' | 'upload' | 'receive';
type Observation = Grant & { seenAt: number, ownerMatch: boolean, differentFromFirst: boolean };
type Stats = Record<Operation | 'first' | 'last', Observation | null> & {
    kind: string, denied: number, expired: number, oauthDenied: number,
    exchanges: number, refreshes: number, issued: Grant | null
};

const hash = (s: string) => createHash('sha256').update(s).digest();
const secret = () => randomBytes(32).toString('hex');
const matches = (value: unknown, digest: Buffer | undefined) =>
    typeof value === 'string' && digest !== undefined && timingSafeEqual(hash(value), digest);
const unixTime = () => Math.floor(Date.now() / 1000);

// Only operator-supplied public keys are trusted. Never discover issuers or URLs from a JWT.
function entraVerifier(config: {keys: (import("node:crypto").JsonWebKey & {kid: string})[], tenant: string, audience: string, client: string}, owner: string) {
    const keys = new Map(config.keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
    assert(keys.size);
    return (token: string) => {
        const parts = token.split('.');
        if (parts.length !== 3 || !parts.every((p) => /^[\w-]+$/.test(p))) return;
        const [header, payload, signature] = parts;
        const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
        const key = keys.get(kid);
        if (alg !== 'RS256' || !key) return;
        if (
            !verify(
                'RSA-SHA256',
                Buffer.from(header + '.' + payload),
                key,
                Buffer.from(signature, 'base64url')
            )
        )
            return;
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
        if (
            claims.ver !== '1.0' ||
            claims.iss !== 'https://sts.windows.net/' + config.tenant + '/' ||
            claims.tid !== config.tenant ||
            claims.aud !== 'api://' + config.audience ||
            claims.appid !== config.client ||
            claims.oid !== owner ||
            claims.scp !== 'Git.Access' ||
            ![claims.iat, claims.nbf, claims.exp].every(Number.isSafeInteger)
        )
            return;
        return { issuedAt: claims.iat, validFrom: claims.nbf, expiresAt: claims.exp };
    };
}

function syntheticIssuer(config: {client: string, clientDigest: string, consentDigest: string},
    stats: Stats, save: () => void, now: () => number) {
    const clientDigest = Buffer.from(config.clientDigest, 'hex');
    const consentDigest = Buffer.from(config.consentDigest, 'hex');
    const callback = 'https://authorization-manager.consent.azure-apim.net/redirect/apim/' + config.client;
    const grants = new Map<string, Grant>();
    let pending: { digest: Buffer, expiresAt: number, challenge: string | null } | undefined;
    let refreshDigest: Buffer | undefined;
    function authorize(url: URL, req: IncomingMessage, res: ServerResponse) {
        const q = url.searchParams;
        const scopes = (q.get('scope') || '').trim().split(/\s+/);
        assert(new Set(q.keys()).size === [...q].length);
        assert(matches(req.headers['x-pilot-consent'], consentDigest));
        assert(q.get('response_type') === 'code' && q.get('client_id') === config.client);
        assert(q.get('redirect_uri') === callback && q.get('state'));
        assert(
            scopes.includes('Git.Access') && scopes.every((s) => ['Git.Access', 'offline_access'].includes(s))
        );
        const challenge = q.get('code_challenge');
        if (challenge !== null)
            assert(q.get('code_challenge_method') === 'S256' && /^[\w-]{43}$/.test(challenge));
        assert(!refreshDigest);
        const code = secret();
        pending = { digest: hash(code), expiresAt: now() + 90, challenge };
        const next = new URL(callback);
        next.searchParams.set('code', code);
        next.searchParams.set('state', q.get('state')!);
        res.writeHead(302, { Location: next.href }).end();
    }
    async function issue(req: IncomingMessage, res: ServerResponse) {
        assert(req.headers['content-type']?.split(';')[0].trim() === 'application/x-www-form-urlencoded');
        let body = '';
        for await (const chunk of req) {
            body += chunk;
            assert(body.length <= 8192);
        }
        const form = new URLSearchParams(body);
        assert(new Set(form.keys()).size === [...form].length);
        if (req.headers.authorization) {
            assert(req.headers.authorization.startsWith('Basic '));
            const [id, password, extra] = Buffer.from(req.headers.authorization.slice(6), 'base64')
                .toString()
                .split(':');
            assert(!extra && id === config.client && matches(password, clientDigest));
        } else {
            assert(
                form.get('client_id') === config.client && matches(form.get('client_secret'), clientDigest)
            );
        }
        const issuedAt = now();
        if (form.get('grant_type') === 'authorization_code') {
            assert(pending && issuedAt < pending.expiresAt && matches(form.get('code'), pending.digest));
            assert(form.get('redirect_uri') === callback);
            if (pending.challenge)
                assert(hash(form.get('code_verifier')!).toString('base64url') === pending.challenge);
            pending = undefined;
            stats.exchanges++;
        } else {
            assert(
                form.get('grant_type') === 'refresh_token' &&
                    matches(form.get('refresh_token'), refreshDigest)
            );
            stats.refreshes++;
        }
        const access = secret();
        const refresh = secret();
        refreshDigest = hash(refresh);
        stats.issued = { issuedAt, expiresAt: issuedAt + 300 };
        grants.set(hash(access).toString('hex'), stats.issued);
        save();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({
                token_type: 'Bearer',
                access_token: access,
                expires_in: 300,
                refresh_token: refresh,
                scope: 'Git.Access offline_access'
            })
        );
    }
    return {
        lookup: (token: string) => grants.get(hash(token).toString('hex')),
        async oauth(req: IncomingMessage, res: ServerResponse) {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Pragma', 'no-cache');
            try {
                const url = new URL(req.url!, 'https://fixture.invalid');
                if (req.method === 'GET' && url.pathname === '/oauth/authorize')
                    return authorize(url, req, res);
                assert(req.method === 'POST' && req.url === '/oauth/token');
                await issue(req, res);
            } catch {
                stats.oauthDenied++;
                save();
                res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":"invalid_request"}');
            }
        }
    };
}

export function createVerifier(filename: string, owner: string, now = unixTime) {
    const config = JSON.parse(readFileSync(filename, 'utf8'));
    assert(['entra', 'synthetic'].includes(config.kind));
    const stats: Stats = {
        kind: config.kind,
        denied: 0,
        expired: 0,
        oauthDenied: 0,
        exchanges: 0,
        refreshes: 0,
        issued: null,
        first: null,
        last: null,
        refs: null,
        upload: null,
        receive: null
    };
    // Atomic snapshots contain timestamps, counters and verification flags only.
    const save = () => {
        writeFileSync('auth.tmp', JSON.stringify(stats), { mode: 0o600 });
        renameSync('auth.tmp', 'auth.json');
    };
    save();
    const issuer = config.kind === 'synthetic' ? syntheticIssuer(config, stats, save, now) : undefined;
    const lookup = issuer?.lookup ?? entraVerifier(config, owner);
    let firstDigest: Buffer | undefined;
    return {
        oauth: issuer?.oauth,
        authorize(header: string | undefined) {
            try {
                const token = /^Bearer ([\w.-]+)$/.exec(header ?? '')?.[1];
                const grant = token && lookup(token);
                const seenAt = now();
                if (grant && grant.issuedAt <= seenAt && (grant.validFrom ?? grant.issuedAt) <= seenAt) {
                    if (seenAt < grant.expiresAt) return { ...grant, seenAt, digest: hash(token) };
                    stats.expired++;
                }
            } catch {
                // Invalid JOSE input must produce exactly the same response as a missing credential.
            }
            stats.denied++;
            save();
        },
        record(grant: Grant & {digest: Buffer, seenAt: number}, operation: Operation) {
            firstDigest ??= grant.digest;
            const event = {
                issuedAt: grant.issuedAt,
                expiresAt: grant.expiresAt,
                seenAt: grant.seenAt,
                ownerMatch: true,
                differentFromFirst: !timingSafeEqual(grant.digest, firstDigest)
            };
            stats.first ??= event;
            stats.last = stats[operation] = event;
            save();
        }
    };
}
