// Production image entry point. Only public deployment configuration is a command argument.
import { existsSync, readFileSync } from 'node:fs';
import { launchAgentGuest, productionLaunch } from './agent-guest.mts';

function requireSafe(value: unknown): asserts value {
    if (!value) throw Error('Unsafe guest process');
}

function checkGuest(uid: number, gid: number, status: string, mounts: string, env: NodeJS.ProcessEnv) {
    requireSafe(uid === 1000 && gid === 1000 && /^Seccomp:\s+2$/m.test(status));
    requireSafe(
        !Object.keys(env).some((k) =>
            /^(?:AZURE_|AWS_|GOOGLE_)|(?:^|_)(?:TOKEN|PASSWORD|SECRET|CREDENTIALS|API_KEY)(?:$|_)/i.test(k)
        )
    );
    const points = mounts
        .trim()
        .split('\n')
        .map((line) => line.split(' '));
    for (const [path, mode] of [
        ['/', 'ro'],
        ['/sandbox', 'rw'],
        ['/tmp', 'rw']
    ]) {
        const rows = points.filter((fields) => fields[4] === path);
        const options = rows[0]?.[5]?.split(',');
        requireSafe(rows.length === 1 && options?.includes(mode) && !options.includes(mode === 'ro' ? 'rw' : 'ro'));
    }
    requireSafe(
        !points.some((fields) =>
            /^\/(?:sandbox\/|opt$|opt\/remote-ahp(?:\/|$)|(?:var\/)?run\/secrets(?:\/|$))/.test(fields[4])
        )
    );
}

async function main() {
    const plan = productionLaunch(process.argv.slice(2));
    if (process.platform !== 'linux' || process.getuid?.() !== 1000 || process.getgid?.() !== 1000 ||
        ['/var/run/secrets/azure/tokens', '/var/run/secrets/kubernetes.io/serviceaccount/token'].some(existsSync))
        throw Error();
    // The launcher separately requires the exact supervisor-issued placeholder.
    const { COPILOT_PROVIDER_API_KEY, ...rest } = process.env;
    checkGuest(process.geteuid!(), process.getegid!(), readFileSync('/proc/self/status', 'utf8'),
        readFileSync('/proc/self/mountinfo', 'utf8'), rest);
    await launchAgentGuest(plan);
}

main().catch(() => { process.exitCode = 1; });
