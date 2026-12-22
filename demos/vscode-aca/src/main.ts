import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { AzureCliCredential } from '@azure/identity';
import { createProvisioner } from '@remote-ahp/aca-provisioning';
import { azureCli, DemoError, managementOptions } from './azure.js';
import { run } from './demo.js';

const state = join(homedir(), '.local/state/remote-ahp/vscode-aca');
const args = process.argv.slice(2);
const usage = `./demos/vscode-aca/run          Create a disposable public ACA and Foundry demo
./demos/vscode-aca/run private  Use an existing, privately routed foundation
./demos/vscode-aca/run down     Recover an interrupted demo

Both setup modes create billable resources. Press Ctrl+C to clean up.`;

async function pause(prompt: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const closed = new AbortController();
    terminal.once('close', () => closed.abort());
    terminal.once('SIGINT', () => closed.abort());
    try { await terminal.question(prompt + '\n', { signal: AbortSignal.any([signal, closed.signal]) }); }
    finally { terminal.close(); }
}

if (args.length > 1 || (args.length === 1 && !['extension', 'private', 'down'].includes(args[0]))) {
    console.log(usage);
    process.exitCode = args.length === 1 && args[0] === '--help' ? 0 : 2;
} else {
    process.umask(0o077);
    const stop = new AbortController();
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop.abort());
    const mode = args[0] === 'down' || args[0] === 'private' ? args[0] : 'public';
    try {
        await run(mode, {
            state, signal: stop.signal, az: azureCli, pause,
            privateNames: { rg: process.env.RG ?? '', group: process.env.GROUP ?? '', account: process.env.FOUNDRY ?? '' },
            provisioner: group => createProvisioner(new AzureCliCredential(managementOptions(group)), group)
        });
    } catch (error) {
        console.error(error instanceof DemoError ? error.message : 'Demo failed. Check permissions and recovery state.');
        if (existsSync(join(state, 'active.json'))) console.error('Recovery: ./demos/vscode-aca/run down');
        process.exitCode = stop.signal.aborted ? 130 : 1;
    }
}
