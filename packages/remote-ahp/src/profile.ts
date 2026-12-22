import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Accept only a complete endpoint emitted by the local bridge, including over --stdio.
export function localEndpoint(url: string) {
    if (typeof url !== 'string') throw Error();
    const match = /^(ws:\/\/127\.0\.0\.1:([1-9]\d{0,4}))\/\?tkn=([0-9a-f]{64})$/i.exec(url);
    if (!match || Number(match[2]) > 65535 || match[2] === '80') throw Error();
    return { address: match[1], connectionToken: match[3] };
}

// Only the disposable loopback credential belongs in an editor profile.
export function settings(url: string) {
    return {
        'chat.remoteAgentHostsEnabled': true,
        'chat.remoteAgentHostsAutoConnect': true,
        'chat.remoteAgentHosts': [{ name: 'Remote - AHP', ...localEndpoint(url) }],
        'chat.agentHost.enabled': true,
        'chat.agentHost.byokModels.enabled': true,
        'chat.agentHost.byokModels.directEndpoints.enabled': true,
        'chat.tools.terminal.enableAutoApprove': false,
        'extensions.autoUpdate': false,
        'telemetry.telemetryLevel': 'off'
    };
}

export function createProfile(profile: ReturnType<typeof settings>) {
    const dir = mkdtempSync(join(tmpdir(), 'remote-ahp-'));
    mkdirSync(join(dir, 'User'), { mode: 0o700 });
    const file = join(dir, 'User', 'settings.json');
    writeFileSync(file, JSON.stringify(profile), { flag: 'wx', mode: 0o600 });
    return { dir, file };
}
