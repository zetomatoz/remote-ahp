import { uuid } from '../first-use.mts';

// Fixed audience and authority. Count lifetime from before the request and reserve two minutes for skew.
export async function exchangeFoundry(tenant: string, clientId: string, assertion: string, send: typeof fetch = fetch) {
    const now = Math.floor(Date.now() / 1000);
    try {
        if (!uuid.test(tenant) || !uuid.test(clientId) || tenant === clientId || !assertion.trim()) throw Error();
        const res = await send('https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token', {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(12000),
            body: new URLSearchParams({
                client_id: clientId,
                grant_type: 'client_credentials',
                client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
                client_assertion: assertion.trim(),
                scope: 'https://cognitiveservices.azure.com/.default'
            })
        });
        if (!res.ok) {
            await res.body?.cancel();
            throw Error();
        }
        const { access_token, token_type, expires_in } = await res.json();
        if (
            token_type !== 'Bearer' ||
            typeof access_token !== 'string' ||
            !/^[A-Za-z0-9._~-]+$/.test(access_token) ||
            !Number.isSafeInteger(expires_in) ||
            expires_in < 600 ||
            expires_in > 86400
        )
            throw Error();
        return { value: access_token, expires: now + expires_in - 120 };
    } catch {
        throw Error('Workload identity exchange failed');
    }
}
