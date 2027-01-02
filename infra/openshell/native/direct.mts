// Launch the immutable image's contributor through ExecSandbox. The disposable
// link secret goes only to stdin. Foundry credentials stay in the supervisor.
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Slot } from '../first-use.mts';
import { path, type platformClient } from '../cluster-rpc.mts';
import { wire } from './wire.mts';

export async function launch(client: Pick<ReturnType<typeof platformClient>, 'grpc'>, slot: Slot, signal: AbortSignal, stop: () => void) {
    signal.throwIfAborted();
    const token = randomBytes(32).toString('hex');
    const command = ['/opt/remote-ahp/server/node', '/opt/remote-ahp/agent-guest.cjs', slot.foundry];
    if (slot.deployment) command.push(slot.deployment);
    const stream = client.grpc.makeServerStreamRequest(path + 'ExecSandbox',
        wire('Launch').encode, wire('Event').decode, {
        sandbox: slot.name, workspaceScope: { workspace: slot.workspace }, command, requestId: randomUUID(),
        noLoginShell: true, stdin: Buffer.from(token)
    });
    signal.addEventListener('abort', () => stream.cancel(), { once: true });
    stream.once('end', stop).once('error', stop);
    const setup = AbortSignal.any([signal, AbortSignal.timeout(65000)]);
    let ready = '';
    while (ready !== 'ready\n') {
        const [event] = await once(stream, 'data', { signal: setup });
        if (!event.stdout?.data) throw Error();
        ready += event.stdout.data.toString();
        if (!'ready\n'.startsWith(ready)) throw Error();
    }
    stream.on('data', stop);
    signal.throwIfAborted();
    return token;
}
