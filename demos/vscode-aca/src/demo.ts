import { stripTypeScriptTypes } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Group, Ownership, Provisioner } from '@remote-ahp/aca-provisioning';
import { account, DemoError, guid, names, requireThat, type Azure, type PrivateNames, type RecordData } from './azure.js';
import { foundation } from './foundation.js';
import { journal, load, lockState } from './state.js';

export interface Operator {
    state: string;
    privateNames?: PrivateNames;
    signal: AbortSignal;
    az: (signal?: AbortSignal) => Azure;
    provisioner: (group: Group) => Provisioner;
    pause: (message: string, signal: AbortSignal) => Promise<void>;
    delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export async function run(mode: 'public' | 'private' | 'down', operator: Operator) {
    const { state, signal } = operator;
    const release = await lockState(state);
    try {
        const previous = await load(state);
        if (!previous && mode === 'down') return console.log('No disposable demo to remove.');
        requireThat(!previous || mode === 'down', 'Previous demo still present.');
        if (mode === 'private') requireThat(operator.privateNames, 'Provide private foundation names.');
        const az = operator.az(signal);
        const { id, tenantId } = await account(az);
        const record: RecordData = previous ?? {
            subscription: id, owner: randomUUID().replaceAll('-', ''),
            private: mode === 'private' ? operator.privateNames : undefined
        };
        const { group, model } = names(record);
        const stateFiles = journal(state, record);
        requireThat(record.subscription === id, 'Select the original demo subscription before cleanup.');
        const api = operator.provisioner(group);
        const delay = operator.delay ?? ((ms, signal) => sleep(ms, undefined, { signal }));

        async function cleanup() {
            console.log('Cleaning up the demo.');
            const owner = await stateFiles.recover();
            // Cleanup must still work after Ctrl+C or cancellation during a management operation.
            await foundation(record, operator.az(), delay).remove(api, async () => {
                if (owner) await api.remove(owner);
            });
            await stateFiles.complete();
            console.log('PASS disposable demo cleanup');
        }

        if (previous) return await cleanup();
        // Graph's signed-in-user command is tenant-scoped and rejects --subscription.
        const objectId = await az<string>('ad', 'signed-in-user', 'show', '--query', 'id');
        const current = await account(az);
        requireThat(current.id === id && current.tenantId === tenantId,
            'Azure subscription or tenant changed during the user lookup.');
        requireThat(guid.test(objectId), 'Select a Microsoft user account.');
        const platform = foundation(record, az, ms => delay(ms, signal));
        if (!record.private) requireThat(!await platform.exists(), 'Generated group already exists. No changes made.');
        const source = await readFile(new URL('../../shared/fixture/anonymous-get.mts', import.meta.url), 'utf8');
        const fixture = Buffer.from(stripTypeScriptTypes(source));
        await stateFiles.begin();
        let active: Ownership | undefined;
        try {
            if (!record.private) await platform.provision(objectId);
            const { route, foundry } = await platform.preflight();
            if (!record.private) await platform.verifyEmpty(api, signal);
            console.log('Preparing the sandbox, Agent Host and protected port.');
            const entry = await api.provision({
                route, foundry, developer: { tenantId, objectId }, signal,
                files: { 'anonymous-get.mjs': fixture }, saveKey: stateFiles.saveKey,
                checkpoint: async owner => { await stateFiles.checkpoint(owner); active = owner; }
            });
            const map = await stateFiles.publish(entry);
            console.log('Use Remote-AHP: Import ACA Workspace... in the signed-in VS Code window.');
            console.log('Session map:', map);
            console.log('Sandbox ID:', entry.sandbox_id);
            console.log('Foundry account:', model);
            const timeout = AbortSignal.any([signal, AbortSignal.timeout(50 * 60_000)]);
            await operator.pause('Connect to demo. After import press Return to remove the local key file.', timeout);
            await stateFiles.forget();
            await operator.pause('Local key removed. Reconnect, then forget the workspace. Press Return to clean up.', timeout);
        } finally {
            try {
                if (active?.sandboxId) {
                    await stateFiles.forget();
                    if (!signal.aborted) console.log('Foundry Responses POSTs:', await api.countResponses(active, model));
                }
            } catch {
                console.log('Could not count Foundry requests. Continuing cleanup.');
            } finally {
                await cleanup();
            }
        }
    } catch (error) {
        if (error instanceof DemoError) throw error;
        throw new DemoError('Demo interrupted or failed. Check the last provisioning phase.');
    } finally {
        await release();
    }
}
