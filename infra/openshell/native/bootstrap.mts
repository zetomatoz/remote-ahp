// First use only. The caller verifies the workspace and persists the random intent
// before calling. This path cannot update a credential or attach an existing sandbox.
import { createHash } from 'node:crypto';
import { status } from '@grpc/grpc-js';
import { intentLabel, uuid } from '../first-use.mts';
import {
    key, profilePolicy, provider, verifyProfile,
    type Destination
} from './renewal.mts';
import type { Api } from '../cluster-rpc.mts';
import { wire } from './wire.mts';

const validId = (id: unknown) => typeof id === 'string' && uuid.test(id);

// Only an explicit NOT_FOUND permits a creation. Permission and transport errors
// must never be interpreted as an empty workspace.
function missing(error: unknown) {
    if ((error as { code?: number })?.code !== status.NOT_FOUND) throw error;
    return undefined;
}

export async function bootstrap(client: Api, workspace: string, destination: Destination, intent: string) {
    if (!validId(intent) || typeof workspace !== 'string' || workspace === 'default' ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspace))
        throw Error('Invalid bootstrap intent');
    const workspaceScope = { workspace };
    // Derive two distinct UUIDs and an inert value from the recorded random UUID.
    // Even a restart before admission sends the identical body for a given request ID.
    const digest = (name: string) => createHash('sha256').update([workspace, intent, name].join('/')).digest('hex');
    function requestId(name: string) {
        const h = digest(name);
        return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
    }
    const profileId = requestId('profile'), createId = requestId('provider');
    const displayName = 'Foundry ' + profileId;
    const fetchProfile = () => client.unary('GetProviderProfile', { workspaceScope, id: provider });
    const fetchProvider = () => client.unary('GetProvider', { workspaceScope, name: provider });
    let profile = await fetchProfile().catch(missing);
    const current = await fetchProvider().catch(missing);
    if (!profile) {
        if (current) throw Error('Unexpected existing provider');
        const profiles = [{ profile: wire('Profile').encode({ ...profilePolicy(destination), displayName }) }];
        const lint = await client.unary('LintProviderProfiles', { workspaceScope, profiles });
        if (!lint.valid || !lint.supportsStablePlaceholder) throw Error('Stable provider profile unavailable');
        const imported = await client.unary('ImportProviderProfiles', { workspaceScope, profiles, requestId: profileId });
        if (!imported.imported) throw Error('Provider profile import unconfirmed');
        profile = await fetchProfile();
    }
    // Both stock mutations are create-only. Recover a lost reply only from the
    // same intent at the original revision, before any real token is issued.
    const profileVersion = '1';
    if (!profile.profile || verifyProfile(profile.profile, profileVersion, destination) !== displayName)
        throw Error('Unexpected bootstrap profile');
    const created = current ?? await client.unary('CreateProvider', {
        workspaceScope, requestId: createId,
        provider: {
            type: provider, profileWorkspace: workspace, credentials: { [key]: 'inactive-' + digest('inert') },
            metadata: { name: provider, workspace, labels: { [intentLabel]: createId } }
        }
    });
    const { provider: p } = current ?? await fetchProvider();
    const m = p?.metadata;
    if (!validId(m?.id) || m.id !== created.provider?.metadata?.id || m.workspace !== workspace ||
        m.name !== provider || m.labels?.[intentLabel] !== createId || m.resourceVersion !== '1' ||
        p.type !== provider || p.profileWorkspace !== workspace || Object.keys(p.config ?? {}).length ||
        Object.keys(p.credentialExpirationTimes ?? {}).length) throw Error('Unexpected bootstrap provider');
    return { providerId: m.id as string, profileVersion };
}
