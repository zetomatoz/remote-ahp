// Explicit live test. A local commit in a newly created sandbox, never a remote push.
import { AzureCliCredential } from '@azure/identity';
import { endpointForRegion, SandboxGroupClient } from '@azure/containerapps-sandbox';
import { createProvisioner, groupRegion, loadProfile, type Assignment, type Ownership, type Profile, type Foundry, type Model } from '@remote-ahp/aca-provisioning';
import { connect, ingressScope } from '@remote-ahp/core';
import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sendPrompt, verifyReply, type ChatCheck } from './prompt.mts';

let phase = 'checking the signed-in Azure CLI user and group';
function ensure(ok: unknown): asserts ok { if (!ok) throw Error(); }
const log = (value: string) => { phase = value; console.log(value); };
const signal = new AbortController();
const cancel = () => signal.abort();
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
const az = async (...args: string[]) => JSON.parse((await promisify(execFile)('az',
    [...args, '--only-show-errors','--output','json'], {timeout:60000})).stdout);

async function exchange(entry: Assignment, key: string, bearer: () => Promise<string>, expected: string, edit: boolean,
    foundryAccount?: string, foundryModel?: Model, prompt?: true | ChatCheck) {
    const bridge = await connect({target:'hello', assignment:entry, foundryAccount, foundryModel}, {
        credential:async()=>key, accessToken:bearer, signal:signal.signal
    });
    const client = new WebSocket(bridge.url);
    client.on('error', () => {});
    const timeout = AbortSignal.any([signal.signal, AbortSignal.timeout(prompt ? 180000 : 90000)]);
    try {
        await once(client,'open',{signal:timeout});
        let seq = 0;
        async function request(method: string, params: object) {
            timeout.throwIfAborted();
            ensure(client.readyState === WebSocket.OPEN);
            const id = ++seq;
            const result = new Promise<any>((resolve, reject) => {
                function read(data: Buffer) {
                    const reply = JSON.parse(data.toString());
                    if (reply.id !== id || reply.method) return;
                    clean();
                    if (reply.error) {
                        console.error('AHP request failed',method,Number(reply.error.code));
                        reject(Error());
                    } else resolve(reply.result);
                }
                function end() { clean(); reject(Error()); }
                function clean() {
                    client.off('message',read);
                    client.off('close',end);
                    timeout.removeEventListener('abort',end);
                }
                client.on('message',read);
                client.once('close',end);
                timeout.addEventListener('abort',end,{once:true});
            });
            client.send(JSON.stringify({jsonrpc:'2.0',id,method,params}));
            return result;
        }
        const hello = await request('initialize',{channel:'ahp-root://',clientId:randomUUID(),protocolVersions:['1.2.0']});
        ensure(hello.protocolVersion==='1.2.0');
        await request('ping',{channel:'ahp-root://'});
        const uri = 'file:///workspace/Program.cs';
        const file = await request('resourceRead',{uri});
        const source = file.encoding === 'base64' ? Buffer.from(file.data,'base64').toString() : file.data;
        ensure(source === expected);
        if (edit) await request('resourceWrite',{uri,encoding:'base64',
            data:Buffer.from(source.replace('Hello, world!', 'Hello from ACA!')).toString('base64')});
        if (prompt === true) {
            log('Sending one synthetic prompt to Copilot CLI through AHP. No tools will be approved.');
            const check = await sendPrompt(client,request,timeout,foundryModel?.deployment ?? 'gpt-5-nano');
            console.log('PASS exact model reply',check.expected,'without tools');
            return check;
        }
        if (prompt) {
            log('Checking the original session and model reply without replaying the prompt');
            await verifyReply(request,prompt);
            console.log('PASS original chat and reply after reconnect');
        }
    } finally {
        client.terminate();
        bridge.close();
        await bridge.closed;
    }
}

async function main() {
    const path = process.env.ACA_GROUP_ID;
    const match = path?.match(/^\/subscriptions\/([a-f0-9-]{36})\/resourceGroups\/([\w.-]+)\/providers\/Microsoft\.App\/sandboxGroups\/([a-z0-9-]+)$/i);
    ensure(match && path && !process.env.AZURE_LOG_LEVEL);
    const [,subscriptionId,resourceGroup,sandboxGroup] = match;
    const group = {subscriptionId,resourceGroup,sandboxGroup,labelKey:'remote-ahp-dotnet'};
    const who = await az('account','show');
    ensure(who.environmentName === 'AzureCloud' && who.user.type === 'user' && who.id === subscriptionId);
    const objectId = await az('ad','signed-in-user','show','--query','id');
    const verify = async () => {
        const current = await az('account','show');
        ensure(who.id === current.id && who.tenantId === current.tenantId && who.user.name === current.user.name);
    };
    await verify();
    const token = new AzureCliCredential({subscription:subscriptionId});
    const directory = fileURLToPath(new URL('../../tests/results/dotnet/',import.meta.url));
    await mkdir(directory,{recursive:true,mode:0o700});
    const journal = join(directory,'sandbox.json');
    const cleanup = async (owner:Ownership) => {
        await verify();
        await createProvisioner(token, { ...group, region: owner.region }).remove(owner);
        await unlink(journal);
        console.log('PASS verified removal of the labelled sandbox');
    };
    if (process.argv[2]==='down') return cleanup(JSON.parse(await readFile(journal,'utf8')));
    const useDefault = process.argv[2] === '--default';
    const prompt = process.argv[2] === '--prompt';
    ensure(process.argv.length === (useDefault || prompt ? 3 : 2));
    const info = await az('resource','show','--ids',path,'--api-version','2026-07-01');
    ensure(info.id.toLowerCase()===path.toLowerCase() && info.properties.provisioningState==='Succeeded' &&
        (info.properties.publicNetworkAccess??'Enabled')==='Enabled' && !info.properties.environmentId && !info.properties.defaultDomain);
    const region = groupRegion(info.location, info.properties.managementEndpoint);
    const api = createProvisioner(token, { ...group, region });
    const profile: Profile = useDefault ? {environment:{},files:{}} :
        await loadProfile(fileURLToPath(new URL('remote-ahp.yaml',import.meta.url)));
    ensure(!profile.environment.checkout && !profile.environment.git?.remote && !profile.environment.nuget?.azureArtifacts);
    const account = process.env.ACA_FOUNDRY_ACCOUNT;
    const identity = process.env.ACA_FOUNDRY_IDENTITY;
    if (prompt && (!account || !identity)) {
        throw Error('Set ACA_FOUNDRY_ACCOUNT and ACA_FOUNDRY_IDENTITY for --prompt.');
    }
    let foundry: Foundry | undefined;
    if (account || identity) {
        ensure(account && identity);
        const attached = Object.keys(info.identity?.userAssignedIdentities ?? {}).filter(id =>
            [id.toLowerCase(),id.split('/').at(-1)?.toLowerCase()].includes(identity.toLowerCase()));
        ensure(attached.length === 1);
        foundry = {account,identityResourceId:attached[0]};
    }
    const client = new SandboxGroupClient(token,endpointForRegion(region),subscriptionId,resourceGroup,sandboxGroup,
        {retryOptions:{maxRetries:0}});
    client.pipeline.removePolicy({name:'logPolicy'});
    client.pipeline.removePolicy({name:'redirectPolicy'});
    let owner: Ownership | undefined;
    let key = '';
    const bearer = async () => {
        await verify();
        const response = await token.getToken(ingressScope);
        await verify();
        return response.token;
    };
    await bearer();
    log('Existing public ' + region + ' group verified. One billable sandbox, user-only ingress, no push.');
    log(useDefault ? 'Default container. No public package reads.' : '.NET container with public NuGet reads.');
    if (foundry) log(prompt ? 'Foundry registration and one billable model turn.' :
        'Registering the selected Foundry model on each connection. No inference request.');
    try {
        const entry = await api.provision({...profile,foundry,route:{network:'public'},developer:{tenantId:who.tenantId,objectId},
            signal:signal.signal, progress:log,
            async checkpoint(next) {
                await writeFile(journal,JSON.stringify(next),{flag:owner?'w':'wx',mode:0o600});
                owner = next;
            },
            async saveKey(_, value) { key = value; },
            async rolledBack() { await unlink(journal); owner = undefined; console.log('Verified sandbox rollback'); }
        });
        async function exec(command: string) {
            const output = await client.sandboxes.exec(entry.sandbox_id,{command},{abortSignal:signal.signal});
            ensure(output.exitCode===0);
            return output.stdout.trim();
        }
        const dev = (command:string) => exec("docker exec -u acadev -e HOME=/home/acadev -w /workspace ahp-workspace bash -ec '" + command + "'");
        log('Checking container user, Git attribution and key isolation');
        await exec('test ! -e /opt/acawss/host.sha256 && test ! -e /opt/acawss/host.key');
        await dev('test "$(whoami)" = acadev && test ! -e ~/host.key && test ! -e ~/host.log && test ! -e /var/run/docker.sock && test "$(git config --local user.name)" = "Remote AHP Agent"');
        const session = (expected: string, edit: boolean, turn?: true | ChatCheck) =>
            exchange(entry,key,bearer,expected,edit,foundry?.account,foundry && profile.environment.model,turn);
        if (useDefault) {
            log('Testing the default image with no profile and no local uploads');
            await dev('test ! -e Program.cs && echo "Default workspace" > Program.cs');
            await session('Default workspace\n',false);
            await session('Default workspace\n',false);
            console.log('PASS default container and reconnect');
            return;
        }
        log('Checking .NET SDK and restored NuGet dependency');
        await dev('test -d ~/.nuget/packages/newtonsoft.json/13.0.3');
        const version = await dev('dotnet --version');
        ensure(/^10\.\d+\.\d+$/.test(version));
        console.log('PASS .NET',version,'and public NuGet restore as acadev');
        ensure((await dev('dotnet run --no-restore')).includes('Hello, world!'));
        await dev('git add -- . && git commit -qm "Initial .NET greeting"');
        const expected = Buffer.from(profile.files['Program.cs']).toString();
        log('Verifying ingress rejects an incorrect key with valid Entra sign-in');
        const unauthorized = new WebSocket('wss://' + entry.host + '/?tkn=' + '0'.repeat(64),{
            headers:{Authorization:'Bearer '+await bearer()},handshakeTimeout:30000
        });
        unauthorized.on('error',()=>{});
        const [,denial] = await once(unauthorized,'unexpected-response',{signal:AbortSignal.timeout(35000)});
        denial.destroy();
        unauthorized.terminate();
        ensure(denial.statusCode===403);
        log('Connecting through the bridge and editing Program.cs via AHP');
        const before = prompt ? await api.countResponses(owner!, foundry!.account,signal.signal) : 0;
        const reply = await session(expected,true,prompt || undefined);
        if (prompt) {
            ensure(reply);
            log('Checking ACA egress decisions for the approved Foundry Responses endpoint');
            let requests = 0;
            for (let i = 0; i < 10 && requests < 1; i++) {
                if (i) await delay(2000,undefined,{signal:signal.signal});
                requests = await api.countResponses(owner!,foundry!.account,signal.signal) - before;
            }
            ensure(requests > 0);
            console.log('PASS new Foundry Responses POSTs',requests);
        }
        log('Building and committing the edit in /workspace as acadev');
        ensure((await dev('dotnet run --no-restore')).includes('Hello from ACA!'));
        const hash = await dev('git commit -qm "Greet Azure Container Apps" -- Program.cs && test -z "$(git status --porcelain)" && git rev-parse HEAD');
        ensure(/^[0-9a-f]{40}$/.test(hash));
        console.log('PASS local commit',hash);
        await delay(500);
        log('Reconnecting with the same key and checking the committed file via AHP');
        await session(expected.replace('Hello, world!', 'Hello from ACA!'),false,reply);
        ensure(await dev('git rev-parse HEAD')===hash);
        console.log('PASS reconnect and commit verification');
    } finally {
        key = '';
        if (owner) await cleanup(owner);
    }
}
main().catch(error=>{
    const reason = error instanceof Error && /^(Sandbox (creation|host setup|ingress verification|credential storage|cleanup)|Set ACA_FOUNDRY_|Model missing or ambiguous$|Model turn failed$|Chat changed$|Unexpected response$|Expected a new chat$)/.test(error.message)
        ? error.message : 'Check the last phase and Azure permissions.';
    console.error('Failure during '+phase+'. '+reason+' If a recovery record remains, run node check.mts down.');
    process.exitCode = 1;
});
