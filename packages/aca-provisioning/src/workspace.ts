import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SandboxesOperations } from '@azure/containerapps-sandbox';
import {
    assignment, check, guid, portRequest, responsesPath, runtimePolicy, sandboxRequest, validatePlan, verifyRuntimePolicy,
    type Assignment, type Developer, type Foundry, type Group, type Route
} from './policy.js';

export interface Ownership extends Group {
    label: string;
    sandboxId?: string;
}

type Phase = 'creation' | 'host setup' | 'ingress verification' | 'credential storage';

export interface Plan {
    route: Route;
    developer: Developer;
    foundry?: Foundry;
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
            owner.sandboxGroup === group.sandboxGroup && (owner.labelKey ?? 'remote-ahp') === labelKey &&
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
        for (const script of ['setup.sh', 'stage-host.sh', 'start.sh', 'resolve.sh']) {
            await upload(script, await asset(script));
        }
        for (const [file, content] of Object.entries(plan.files ?? {})) {
            check(/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(file));
            await upload('files/' + file, content);
        }

        // Allow only pinned downloads during setup. No key has been generated yet.
        const hosts = (await asset('bootstrap-hosts.txt')).toString().trim().split(/\r?\n/);
        await api.setEgressPolicy(id, {
            defaultAction: 'Deny', hostRules: hosts.map(pattern => ({ pattern, action: 'Allow' }))
        }, options);
        await exec(`cd ${remote} && (nohup bash -c 'bash setup.sh; echo $? >status' >setup.log 2>&1 </dev/null & echo started)`);
        let status = 'waiting';
        for (let i = 0; i < 75 && status === 'waiting'; i++) {
            await delay(4000, abortSignal);
            status = await exec(`cd ${remote}; cat status 2>/dev/null || echo waiting`);
        }
        check(status === '0');
        const policy = await api.setEgressPolicy(id, runtimePolicy(plan.foundry), options);
        verifyRuntimePolicy(policy, plan.foundry);
        await delay(5000, abortSignal);
        if (plan.foundry?.privateIp) {
            const domain = plan.foundry.account + '.services.ai.azure.com';
            check(await exec(`bash ${remote}/resolve.sh ${domain}`) === plan.foundry.privateIp);
        }
        const key = randomBytes(32).toString('hex');
        await upload('host.key', Buffer.from(key));
        check(await exec(`cd ${remote} && bash start.sh`) === 'Agent Host ready');
        return key;
    }

    async function provision(input: Plan) {
        // Callers may change their selection while waiting for Azure. Bind the approved plan once.
        const plan = { ...input, developer: { ...input.developer }, route: { ...input.route },
            foundry: input.foundry && { ...input.foundry }, files: { ...input.files } };
        const abortSignal = bounded(plan.signal, 15 * 60_000);
        const { developer, route } = plan;
        const owner: Ownership = { ...group, label: route.network + '-' + randomBytes(6).toString('hex') };
        await safe('Invalid plan or sandbox preflight failed.', async () => {
            abortSignal.throwIfAborted();
            validatePlan(group, developer, route, plan.foundry);
            check(!await lookup(owner, abortSignal));
            await plan.checkpoint(Object.freeze({ ...owner }));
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
            let sandbox = await api.create(sandboxRequest({ [labelKey]: owner.label }, route), options);
            check(guid.test(sandbox.id) && sandbox.labels?.[labelKey] === owner.label);
            const id = owner.sandboxId = sandbox.id;
            await plan.checkpoint(Object.freeze({ ...owner }));
            for (let i = 0; sandbox.state === 'Creating' && i < 90; i++) {
                await delay(2000, abortSignal);
                sandbox = await api.get(id, options);
            }
            check(sandbox.id === id && sandbox.state === 'Running' && sandbox.labels?.[labelKey] === owner.label);
            check((sandbox.customerVnetConnectionName ?? undefined) ===
                (route.network === 'private' ? route.vnetConnection : undefined));
            check((await api.listPorts(id, options)).ports.length === 0);
            report('host setup');
            const key = await stage(id, plan, abortSignal);
            report('ingress verification');
            check((await api.listPorts(id, options)).ports.length === 0);
            abortSignal.throwIfAborted();
            await api.addPort(id, portRequest(developer), options);
            const entry = assignment(id, (await api.listPorts(id, options)).ports, developer, route);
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
