import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SandboxesOperations } from '@azure/containerapps-sandbox';
import { fetchAzureRepo } from './azureRepos.js';
import { azureRepository, type AzureReposToken } from './git.js';
import { runtimeConfig, workloadIdentities, type Environment, type GitAuthor } from './environment.js';
import { validateFiles } from './files.js';
import {
    assignment, check, guid, legacyRegion, portRequest, responsesPath, runtimePolicy, sandboxRequest, validatePlan, verifyRuntimePolicy,
    type Assignment, type Developer, type Foundry, type Group, type Route
} from './policy.js';

export interface Ownership extends Group {
    label: string;
    sandboxId?: string;
}

type Phase = 'creation' | 'host setup' | 'ingress verification' | 'credential storage' |
    'disk prerequisite check' | 'container image pull' | 'container startup' | 'Agent Host download' |
    'Azure Repos checkout' | 'file staging' | 'Agent Host extraction' | 'Git setup or postCreateCommand' | 'egress policy verification' |
    'private listener startup' | 'listener runtime' | 'Agent Host startup' | 'listener handshake' |
    'listener credential delivery' | 'port binding' | 'internal connection refused' | 'internal authorization' |
    'internal connection reset' | 'internal server unavailable';

export interface Plan {
    route: Route;
    developer: Developer;
    foundry?: Foundry;
    environment?: Environment;
    /** Parsed provider data. Revalidated before the first write. */
    manifest?: unknown;
    /** A verified caller's commit attribution, separate from repository authorization. */
    caller?: GitAuthor;
    /** Reauthorize the one approved checkout with the original developer account. */
    azureRepos?: AzureReposToken;
    files?: Readonly<Record<string, Uint8Array>>;
    /** Durably record the unused label before creation, then record the returned ID. */
    checkpoint: (ownership: Readonly<Ownership>) => Promise<void>;
    /** Store the key separately from the verified session entry. */
    saveKey: (entry: Readonly<Assignment>, key: string) => Promise<void>;
    /** Release recovery metadata only after rollback has been verified. */
    rolledBack?: () => Promise<void>;
    progress?: (phase: Phase) => void;
    signal?: AbortSignal;
}

export interface Provisioner {
    provision(plan: Plan): Promise<Assignment>;
    remove(owner: Ownership, signal?: AbortSignal): Promise<void>;
    isEmpty(signal?: AbortSignal): Promise<boolean>;
    countResponses(owner: Ownership, account: string, signal?: AbortSignal): Promise<number>;
}

const remote = '/opt/acawss';
const asset = (file: string) => readFile(new URL('../assets/' + file, import.meta.url));
const wait = (ms: number, signal: AbortSignal): Promise<void> => sleep(ms, undefined, { signal });

function bounded(signal: AbortSignal | undefined, ms: number) {
    const timeout = AbortSignal.timeout(ms);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Azure errors can include full request URLs and remote commands. Only expose fixed phases.
async function safe<T>(message: string, task: () => Promise<T>): Promise<T> {
    try { return await task(); }
    catch { throw Error(message); }
}

export function workspace(group: Group, api: SandboxesOperations, delay = wait): Provisioner {
    const labelKey = group.labelKey ?? 'remote-ahp';

    async function lookup(owner: Ownership, abortSignal: AbortSignal) {
        check(owner.subscriptionId === group.subscriptionId && owner.resourceGroup === group.resourceGroup &&
            owner.sandboxGroup === group.sandboxGroup && (owner.region ?? legacyRegion) === (group.region ?? legacyRegion) &&
            (owner.labelKey ?? 'remote-ahp') === labelKey &&
            /^(private|public)-[a-f0-9]{12}$/.test(owner.label));
        let id: string | undefined;
        for await (const row of api.list({ labels: { [labelKey]: owner.label }, abortSignal })) {
            check(!id && row.labels?.[labelKey] === owner.label && guid.test(row.id) &&
                (owner.sandboxId === undefined || row.id === owner.sandboxId));
            id = row.id;
        }
        return id;
    }

    async function remove(owner: Ownership, signal?: AbortSignal) {
        return safe('Sandbox cleanup unconfirmed. Verify ownership before retrying.', async () => {
            const abortSignal = bounded(signal, 100_000);
            const id = await lookup(owner, abortSignal);
            if (!id) return;
            await api.delete(id, { abortSignal });
            for (let i = 0; i < 45; i++) {
                if (!await lookup(owner, abortSignal)) return;
                await delay(2000, abortSignal);
            }
            throw Error();
        });
    }

    async function stage(id: string, plan: Plan, abortSignal: AbortSignal) {
        const options = { abortSignal };
        async function exec(command: string) {
            const result = await api.exec(id, { command }, options);
            check(result.exitCode === 0);
            return result.stdout.trim();
        }
        async function upload(name: string, bytes: Uint8Array) {
            const result = await api.writeFile(id, remote + '/' + name, bytes, { ...options, mode: 0o600 });
            check(result.success && (result.bytesWritten === undefined || result.bytesWritten === bytes.length));
        }
        await exec(`mkdir -m 700 ${remote} && mkdir -m 700 ${remote}/files`);
        const config = runtimeConfig(plan.environment ?? {}, plan.caller);
        await upload('runtime.json', Buffer.from(JSON.stringify(config)));
        await upload('ingress.mjs', await readFile(new URL('./ingress.js', import.meta.url)));
        for (const script of ['setup.sh', 'stage-host.sh', 'configure.sh', 'start.sh', 'resolve.sh']) {
            await upload(script, await asset(script));
        }
        for (const [file, content] of Object.entries(plan.files ?? {})) {
            const slash = file.lastIndexOf('/');
            if (slash !== -1) await exec(`mkdir -p -- ${remote}/files/${file.slice(0, slash)}`);
            await upload('files/' + file, content);
        }

        // Allow only pinned downloads during setup. No key has been generated yet.
        const hosts = (await asset('bootstrap-hosts.txt')).toString().trim().split(/\r?\n/);
        await api.setEgressPolicy(id, {
            defaultAction: 'Deny', hostRules: hosts.map(pattern => ({ pattern, action: 'Allow' }))
        }, options);
        async function run(script: 'setup.sh' | 'configure.sh') {
            await exec(`cd ${remote} && rm -f status && (nohup bash -c 'bash ${script}; echo $? >status' >/dev/null 2>&1 </dev/null & echo started)`);
            let status = 'waiting';
            for (let i = 0; i < 120 && status === 'waiting'; i++) {
                await delay(4000, abortSignal);
                status = await exec(`cd ${remote}; cat status 2>/dev/null || echo waiting`);
            }
            if (status !== '0') {
                const steps = new Map<string, Phase>([['tools','disk prerequisite check'],['pull','container image pull'],
                    ['container','container startup'],['host','Agent Host download'],['files','file staging'],
                    ['extract','Agent Host extraction'], ['configure','Git setup or postCreateCommand']]);
                plan.progress?.(steps.get(await exec(`cd ${remote}; cat step`)) ?? 'host setup');
                throw Error();
            }
        }
        await run('setup.sh');
        try {
            const policy = await api.setEgressPolicy(id, runtimePolicy(plan.foundry, plan.environment, plan.manifest), options);
            verifyRuntimePolicy(policy, plan.foundry, plan.environment, plan.manifest);
        } catch { plan.progress?.('egress policy verification'); throw Error(); }
        await delay(5000, abortSignal);
        if (plan.foundry?.privateIp) {
            const domain = plan.foundry.account + '.services.ai.azure.com';
            check(await exec(`bash ${remote}/resolve.sh ${domain}`) === plan.foundry.privateIp);
        }
        const checkout = config.checkout;
        if (checkout && azureRepository(checkout.git)) {
            try {
                await upload('checkout.mjs', await readFile(new URL('./checkout.js', import.meta.url)));
                const target = '/run/remote-ahp/checkout.mjs';
                await exec(`docker cp ${remote}/checkout.mjs ahp-workspace:${target} && docker exec ahp-workspace chmod 444 ${target}`);
                await fetchAzureRepo(api, id, checkout, plan.azureRepos!, config.user, config.folder, abortSignal);
            } catch { plan.progress?.('Azure Repos checkout'); throw Error(); }
        }
        await run('configure.sh');
        const key = randomBytes(32).toString('hex');
        await upload('host.sha256', Buffer.from(createHash('sha256').update(key).digest('hex')));
        try { check(await exec(`cd ${remote} && bash start.sh`) === 'Agent Host ready'); }
        catch {
            const steps = new Map<string, Phase>([['gate-runtime','listener runtime'],['inner','Agent Host startup'],['probe','listener handshake'],
                ['loading','listener credential delivery'],['binding','port binding'],['refused','internal connection refused'],
                ['denied','internal authorization'],['reset','internal connection reset'],['unavailable','internal server unavailable']]);
            const step = await exec(`cd ${remote}; if [ "$(cat step)" = inner ] || [ ! -s ingress.status ]; then cat step; else tail -1 ingress.status; fi`);
            plan.progress?.(steps.get(step) ?? 'private listener startup');
            throw Error();
        }
        return key;
    }

    async function provision(input: Plan) {
        // Callers may change their selection while waiting for Azure. Bind the approved plan once.
        const plan = { ...input, manifest: structuredClone(input.manifest), developer: { ...input.developer }, route: { ...input.route },
            foundry: input.foundry && { ...input.foundry }, files: structuredClone(input.files ?? {}),
            environment: structuredClone(input.environment ?? {}), caller: input.caller && { ...input.caller } };
        const abortSignal = bounded(plan.signal, 15 * 60_000);
        const { developer, route } = plan;
        const owner: Ownership = { ...group, label: route.network + '-' + randomBytes(6).toString('hex') };
        const request = await safe('Invalid plan or sandbox preflight failed.', async () => {
            abortSignal.throwIfAborted();
            validatePlan(group, developer, route, plan.foundry);
            validateFiles(plan.files);
            check(!plan.environment.checkout || !Object.keys(plan.files).length);
            const request = sandboxRequest({ [labelKey]: owner.label }, route, plan.environment.diskImage, plan.manifest);
            runtimePolicy(plan.foundry, plan.environment, plan.manifest);
            runtimeConfig(plan.environment, plan.caller);
            if (plan.environment.checkout && azureRepository(plan.environment.checkout.git)) {
                check(typeof plan.azureRepos === 'function');
            }
            for (const id of workloadIdentities(plan.environment)) {
                check(id.split('/')[2].toLowerCase() === group.subscriptionId.toLowerCase());
            }
            check(!await lookup(owner, abortSignal));
            await plan.checkpoint(Object.freeze({ ...owner }));
            return request;
        });

        let phase: Phase = 'creation';
        function report(next: Phase) {
            phase = next;
            plan.progress?.(next);
        }
        try {
            const options = { abortSignal };
            report('creation');
            abortSignal.throwIfAborted();
            let sandbox = await api.create(request, options);
            check(guid.test(sandbox.id) && sandbox.labels?.[labelKey] === owner.label);
            const id = owner.sandboxId = sandbox.id;
            await plan.checkpoint(Object.freeze({ ...owner }));
            for (let i = 0; sandbox.state === 'Creating' && i < 90; i++) {
                await delay(2000, abortSignal);
                sandbox = await api.get(id, options);
            }
            check(sandbox.id === id && sandbox.state === 'Running' && sandbox.labels?.[labelKey] === owner.label);
            check((sandbox.customerVnetConnectionName ?? undefined) === route.vnetConnection);
            check((await api.listPorts(id, options)).ports.length === 0);
            report('host setup');
            const key = await stage(id, plan, abortSignal);
            report('ingress verification');
            check((await api.listPorts(id, options)).ports.length === 0);
            abortSignal.throwIfAborted();
            await api.addPort(id, portRequest(developer), options);
            const entry = assignment(id, (await api.listPorts(id, options)).ports, developer, route, group.region);
            report('credential storage');
            abortSignal.throwIfAborted();
            await plan.saveKey(Object.freeze(entry), key);
            abortSignal.throwIfAborted();
            return entry;
        } catch {
            // Rollback has its own deadline even if the caller cancelled the operation.
            await remove(owner);
            if (plan.rolledBack) await safe('Sandbox removed. Local cleanup failed.', plan.rolledBack);
            throw Error(abortSignal.aborted ? 'Sandbox setup cancelled.' : `Sandbox ${phase} failed.`);
        }
    }

    return {
        provision, remove,
        isEmpty: signal => safe('Sandbox inventory unavailable.', async () => {
            for await (const _ of api.list({ abortSignal: bounded(signal, 60_000) })) return false;
            return true;
        }),
        countResponses: (owner, account, signal) => safe('Foundry request count unavailable.', async () => {
            const abortSignal = bounded(signal, 60_000);
            const id = await lookup(owner, abortSignal);
            check(id && owner.sandboxId === id);
            const decisions = await api.getEgressDecisions(id, { abortSignal });
            return decisions.http.allowed.filter(item => item.host === account + '.services.ai.azure.com' &&
                item.path === responsesPath && item.method === 'POST' && item.scheme === 'https').length;
        })
    };
}
