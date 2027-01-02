// Compare the effective provider-derived policy, which is absent from the authored
// sandbox template. The first successful check pins the attachment in the journal.
import { isDeepStrictEqual as same } from 'node:util';
import type { Api } from '../cluster-rpc.mts';
import { template, uuid, type Slot } from '../first-use.mts';
import {
    checkInstallation, profilePolicy, provider,
    type Destination, type Pin
} from './renewal.mts';

export function pinFrom(data: Record<string, string>): Pin {
    const { sandboxId, providerId, attachmentEpoch, profileVersion, policyHash } = data;
    const ids = [sandboxId, providerId, attachmentEpoch];
    if (new Set(ids).size !== 3 || ids.some(id => !uuid.test(id)) ||
        profileVersion !== '1' || !/^(?:sha256:)?[a-f0-9]{64}$/.test(policyHash)) throw Error('Invalid provider binding');
    return { sandboxId, providerId, attachmentEpoch, profileVersion, policyHash };
}

function effectiveBinding(cfg: Record<string, any>, workspace: string, destination: Destination, policy: object) {
    const rule = '_provider_' + provider.replaceAll('-', '_');
    const { endpoints, binaries } = profilePolicy(destination);
    const expected = { [rule]: { name: rule, endpoints: [{ ...endpoints[0], providerCredentialed: true }], binaries } };
    const approval = cfg.settings?.proposal_approval_mode?.value?.stringValue;
    const { networkPolicies, ...rest } = cfg.policy ?? {};
    const { policyHash, providerAttachmentEpoch: attachmentEpoch } = cfg;
    if (cfg.workspace !== workspace || cfg.configurationAdmitted !== true || cfg.policySource !== 1 ||
        cfg.policyValidationFailureMode !== 'fail_closed' || cfg.supervisorMiddlewareServices?.length ||
        (approval && approval !== 'manual') || !same(networkPolicies, expected) ||
        !same({ ...rest, networkPolicies: {} }, policy) ||
        !uuid.test(attachmentEpoch) || !/^(?:sha256:)?[a-f0-9]{64}$/.test(policyHash))
        throw Error('Unexpected effective provider policy');
    return { attachmentEpoch: attachmentEpoch as string, policyHash: policyHash as string };
}

export async function captureBinding(client: Api, slot: Slot, id: string) {
    const { workspace, name, foundry, binary } = slot;
    const lookup = { workspaceScope: { workspace }, name };
    const spec = template(slot);
    const { sandbox: s } = await client.unary('GetSandbox', lookup);
    if (!foundry || !binary || s?.metadata?.id !== id || s.metadata.name !== name || s.metadata.workspace !== workspace ||
        s.metadata.labels?.['owner-id'] !== slot.ownerId || s.status?.phase !== 2 ||
        s.spec?.template?.image !== slot.image || s.spec.template.runtimeClassName !== spec.template.runtimeClassName ||
        !same(s.spec.command, spec.command) || !same(s.spec.environment, spec.environment) ||
        !same(s.spec.providers, [provider]) || Object.keys(s.spec.policy?.networkPolicies ?? {}).length)
        throw Error('Unverified direct sandbox');
    const cfg = await client.unary('GetSandboxConfig', lookup);
    return effectiveBinding(cfg, workspace, { host: foundry + '.openai.azure.com', port: 443, binary }, spec.policy);
}

export async function checkActive(client: Api, slot: Slot, id: string, data: Record<string, string>) {
    const pin = pinFrom(data);
    const active = await captureBinding(client, slot, id);
    if (pin.sandboxId !== id || active.attachmentEpoch !== pin.attachmentEpoch ||
        active.policyHash !== pin.policyHash) throw Error('Provider attachment changed');
    await checkInstallation(client.unary, { ...pin, workspace: slot.workspace, sandbox: slot.name });
}
