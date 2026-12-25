import { strict as assert } from 'node:assert';
import { waitFor } from './lab.mts';
import { callback, connection, connected, control, login } from './hook-manager.mts';
export async function authorizeTestUser(owner: string, origin: string, done: string, consent: string) {
    const regional = 'https://logic-apis-eastus2.consent.azure-apim.net';
    const cookies = new Map<string, string>();
    async function redirect(
        url: URL,
        expected: string,
        headers: Record<string, string> = {},
        hops = 0
    ): Promise<URL> {
        const cookie = cookies.get(url.origin);
        const response = await fetch(url, {
            redirect: 'manual',
            headers: cookie ? { Cookie: cookie, ...headers } : headers,
            signal: AbortSignal.timeout(30000)
        });
        const set = response.headers.getSetCookie();
        if (set.length) cookies.set(url.origin, set.map((item) => item.split(';')[0]).join('; '));
        assert([301, 302, 303, 307, 308].includes(response.status));
        const next = new URL(response.headers.get('location')!, url);
        assert(!next.username && !next.password);
        if (expected === done && hops < 3 && next.origin === regional) {
            if (next.pathname === '/confirm') {
                const consentCode = next.searchParams.get('code');
                assert(consentCode && next.searchParams.has('state'));
                await control(connection(owner) + '/confirmConsentCode', 'POST', { consentCode });
                console.error('Confirmed disposable issuer grant via ARM.');
                return new URL(done);
            }
            assert(next.pathname === new URL(callback).pathname);
            return redirect(next, done, {}, hops + 1);
        }
        assert(next.origin + next.pathname === expected, 'Untrusted OAuth redirect.');
        return next;
    }
    const link = await login(owner, done);
    const authorize = await redirect(link, origin + '/oauth/authorize');
    const consented = await redirect(authorize, callback, { 'X-Pilot-Consent': consent });
    const success = await redirect(consented, done);
    assert(!success.searchParams.has('error'));
    const consentCode = success.searchParams.get('consentCode');
    if (consentCode) await control(connection(owner) + '/confirmConsentCode', 'POST', { consentCode });
    await waitFor(() => connected(owner), 10);
    console.error('Synthetic authorization-code connection ready.');
}
