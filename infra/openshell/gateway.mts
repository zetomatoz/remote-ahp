// The developer's delegated token is valid only at the Remote AHP edge.
// Its object ID is also the sandbox owner label in OpenShell audit events.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { validateAccess, uuid, type Access } from './identity.mts';

export function developer(config: Access, keys?: JWTVerifyGetKey) {
    validateAccess(config);
    const authority = 'https://login.microsoftonline.com/' + config.tenant;
    const jwks = keys ?? createRemoteJWKSet(new URL(authority + '/discovery/v2.0/keys'));
    return async (header: string) => {
        if (!/^Bearer [\w.-]+$/.test(header)) throw Error();
        const { payload: p } = await jwtVerify(header.slice(7), jwks, {
            algorithms: ['RS256'], issuer: authority + '/v2.0', audience: config.apiId,
            requiredClaims: ['exp', 'nbf', 'iat', 'sub', 'oid']
        });
        if (p.ver !== '2.0' || p.aud !== config.apiId || p.tid !== config.tenant || p.azp !== config.clientId ||
            p.idtyp === 'app' || typeof p.scp !== 'string' || !p.scp.split(' ').includes('Sandbox.Use') ||
            !Array.isArray(p.roles) || !p.roles.includes('Sandbox.Developer') ||
            typeof p.oid !== 'string' || !uuid.test(p.oid)) throw Error();
        return { ownerId: p.oid, expires: p.exp! * 1000 };
    };
}
