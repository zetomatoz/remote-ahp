import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { visit } from 'jsonc-parser';

export const ingressScope = 'https://auth.adcproxy.io/.default';
export type TokenProvider = (signal: AbortSignal) => Promise<string>;

export const authModes = ['none', 'token', 'bearer'] as const;
export type Auth = typeof authModes[number];
export const isWebSocket = (target: string) => /^wss?:\/\//i.test(target);
export interface FoundryModel {
    deployment: string;
    displayName?: string;
    maxInputTokens?: number;
    maxOutputTokens?: number;
}
export interface Host {
    target: string;
    auth?: Auth;
    sessionsFile?: string;
    /** A locally provisioned session entry. Mutually exclusive with a map file. */
    assignment?: { sandbox_id: string; host: string } & ({ ip: string } | { network: 'public' });
    foundryAccount?: string;
    foundryModel?: FoundryModel;
}
export type Destination =
    | { kind: 'direct'; url: string; auth: Auth }
    | ({ kind: 'aca'; host: string; id: string; foundryAccount?: string; foundryModel?: FoundryModel } &
        ({ network: 'private'; ip: string } | { network: 'public'; ip?: never }));

function invalid(): never { throw Error('Invalid destination or session map.'); }

const alias = /^[a-z0-9][a-z0-9-]{0,62}$/;
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}azurecontainerapps\.io$/;
// One port label and the Azure region, with an explicit public assignment.
const publicHostname = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z][a-z0-9]{1,62}\.adcproxy\.io$/;
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// JSON.parse alone silently accepts duplicate keys, including escaped aliases.
function session(text: string, name: string): Extract<Destination, {kind: 'aca'}> {
    const keys: Set<string>[] = [];
    visit(text, {
        onObjectBegin() { keys.push(new Set()); },
        onObjectProperty(key) {
            const current = keys.at(-1)!;
            if (current.has(key)) invalid();
            current.add(key);
        },
        onObjectEnd() { keys.pop(); },
        onError: invalid
    }, { disallowComments: true });
    const map = JSON.parse(text);
    const hosts = new Set<string>(), ids = new Set<string>();
    if (!map || typeof map !== 'object' || Array.isArray(map)) invalid();
    for (const [key, value] of Object.entries(map)) {
        if (!alias.test(key) || !value || typeof value !== 'object' || Object.keys(value).length !== 3) invalid();
        const { host, ip, network, sandbox_id: id } = value as Record<string, unknown>;
        if (typeof host !== 'string' || host.length > 253 || hosts.has(host) ||
            typeof id !== 'string' || !guid.test(id) || ids.has(id.toLowerCase())) invalid();
        if (network === 'public') {
            if (!publicHostname.test(host) || ip !== undefined) invalid();
        } else if (network !== undefined || !hostname.test(host) ||
            typeof ip !== 'string' || !isIPv4(ip) || !/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip)) invalid();
        hosts.add(host);
        ids.add(id.toLowerCase());
    }
    if (!Object.hasOwn(map, name)) invalid();
    const { host, ip, network, sandbox_id: id } = map[name];
    return network === 'public' ? { kind: 'aca', network, host, id } : { kind: 'aca', network: 'private', host, ip, id };
}

/** Validate CLI or editor input before asking for credentials or opening a map. */
export function validateHost({ target, auth, sessionsFile, assignment, foundryAccount, foundryModel }: Host) {
    try {
        if (typeof target !== 'string') invalid();
        if (isWebSocket(target)) {
            if (assignment !== undefined || sessionsFile !== undefined || foundryAccount !== undefined || foundryModel !== undefined ||
                /[?#@\\\s\x00-\x1f]/.test(target)) invalid();
            const url = new URL(target);
            if (!url.hostname || url.port === '0' || (auth !== undefined && !authModes.includes(auth))) invalid();
            if (url.protocol === 'ws:') {
                if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
                if (url.hostname !== '[::1]' && !(isIPv4(url.hostname) && url.hostname.startsWith('127.'))) invalid();
            }
            return { kind: 'direct', url: url.href, auth: auth ?? 'none' } as const;
        }
        if (!alias.test(target) || auth !== undefined || (assignment !== undefined && sessionsFile !== undefined) ||
            (foundryAccount !== undefined && !/^[a-z][a-z0-9]{2,40}$/.test(foundryAccount))) invalid();
        if (foundryModel !== undefined) {
            const {deployment,displayName,maxInputTokens,maxOutputTokens} = foundryModel;
            if (!foundryAccount || typeof deployment !== 'string' || !/^[\w][\w.-]{0,63}$/.test(deployment) ||
                (displayName !== undefined && (typeof displayName !== 'string' || !/^[\w .()-]{1,80}$/.test(displayName))) ||
                [maxInputTokens,maxOutputTokens].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1 || n > 2_000_000))) invalid();
            foundryModel = Object.freeze({ deployment, displayName, maxInputTokens, maxOutputTokens });
        }
        return { kind: 'aca', target, sessionsFile, assignment, foundryAccount, foundryModel } as const;
    } catch { return invalid(); }
}

export function resolveHost(host: Host): Destination {
    const route = validateHost(host);
    if (route.kind === 'direct') return route;
    try {
        const text = route.assignment === undefined
            ? readFileSync(route.sessionsFile ?? join(homedir(), '.config', 'remote-ahp', 'sessions.json'), 'utf8')
            : JSON.stringify({ [route.target]: route.assignment });
        const result = session(text, route.target);
        return { ...result, foundryAccount: route.foundryAccount, ...(route.foundryModel && { foundryModel: route.foundryModel }) };
    } catch { return invalid(); }
}

export function validateSecret(destination: Destination, secret: string) {
    const valid = destination.kind === 'aca' ? /^[A-Za-z0-9._~-]{16,1024}$/.test(secret) :
        destination.auth === 'none' ? secret === '' : /^[!-~]{1,16384}$/.test(secret);
    if (typeof secret !== 'string' || !valid) throw Error('Invalid credential.');
}
