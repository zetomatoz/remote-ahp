import { connect as startBridge, ingressScope, TokenProvider } from '@remote-ahp/core';
import { accountKey, guid, microsoft, readCredential, secretKey, type SignIn } from './authentication';
import { azureCli, cliAccount, cliHelp, cliToken } from './azureCli';
import { imported, importWorkspace, forget } from './importWorkspace';
import { hasOpenShell, policy, managedGit, sandboxes, sandboxHosts, sandboxTurnCheck, forgetSandboxKey, type SandboxHost } from './sandboxes';
import vscode = require('vscode');
import { gateway, NoSandboxCapacity, prepareSandbox } from './openShell';
import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { Host, authModes, executable, isWebSocket, launch, plan } from './bridge';

function isSandbox(host: Host): host is SandboxHost { return 'recordId' in host; }
export interface Client {
    namespace: string;
    name: string;
    category: string;
    connectionHint: string;
    check?: () => string | undefined;
    register(url: string, signal: AbortSignal, log: (message: string) => void): Promise<void> | void;
}

async function choose(hosts: Host[], title: string, placeHolder: string, openShell = false): Promise<Host | 'openshell' | undefined> {
    const pick = await vscode.window.showQuickPick([
        ...(openShell ? [{ label: 'Connect to OpenShell Sandbox', description: 'Personal workspace', host: 'openshell' as const }] : []),
        ...hosts.map(host => isSandbox(host) ? { label: host.name, description: 'Sandbox', host } :
            { label: host.target, description: 'savedKey' in host ? 'Imported ACA workspace' : '', host }),
        { label: 'Enter a session name or WebSocket URL...', description: '', host: undefined }
    ], { title, placeHolder });
    if (!pick || pick.host) return pick?.host;

    const target = (await vscode.window.showInputBox({
        prompt: 'Azure session name or trusted WebSocket URL without credentials',
        placeHolder: 'fix or wss://agents.example.org/ahp'
    }))?.trim();
    if (!target) return;
    if (!isWebSocket(target)) return { target };

    const auth = await vscode.window.showQuickPick(authModes, { title: 'Server authentication' });
    if (auth === 'none' || auth === 'token' || auth === 'bearer') return { target, auth };
}

export function activateClient(context: vscode.ExtensionContext, client: Client) {
    const { name, namespace } = client;
    const output = vscode.window.createOutputChannel(name, { log: true });
    const log = (s: string) => output.info(s);
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    status.command = namespace + '.disconnect';
    status.tooltip = 'Disconnect ' + name;
    let stop: (() => void) | undefined;
    let busy = false;
    let operation: AbortController | undefined;
    const configured = () => [...imported(context), ...vscode.workspace.getConfiguration(namespace).get<Host[]>('hosts', [])
        .filter(host => !('recordId' in host || 'identity' in host || 'savedKey' in host))];
    const hosts = () => [...sandboxHosts(context), ...configured()];

    async function start(host: Host, override: string, signal: AbortSignal, disconnect: () => void) {
        const { args, needsSecret } = plan(host);
        if (override) {
            if ('savedKey' in host || host.assignment) {
                log('Clear ' + namespace + '.executable to use integrated sign-in for a saved workspace.');
                throw Error();
            }
            const exe = executable(override);
            const secret = !needsSecret ? '' : host.credentialFile ?
                (await readFile(host.credentialFile, 'utf8')).trimEnd() :
                await vscode.window.showInputBox({ password: true, prompt: 'Enter the credential for this connection' });
            if (needsSecret && !secret) throw Error();
            signal.throwIfAborted();
            log('Starting the configured executable. It manages its own Azure sign-in.');
            const { child, ready } = launch(exe, args, secret ?? '', log);
            signal.addEventListener('abort', () => child.kill(), { once: true });
            child.once('close', disconnect);
            return ready;
        }
        let token: TokenProvider | undefined;
        let source = 'VS Code';
        const check = isSandbox(host) && sandboxTurnCheck(context, namespace, host);
        const bridge = await startBridge(host, {
            signal,
            beforeTurn: check ? async request => {
                const current = AbortSignal.any([signal, request]);
                try { await check(current); }
                catch {
                    if (!current.aborted) {
                        const message = 'Turn stopped before sending. Check the original gateway and account, disconnect, then use Sandboxes... → Connect Managed Foundry... and reconnect.';
                        log(message);
                        void vscode.window.showErrorMessage(message);
                    }
                    throw Error('Model connection unverified.');
                }
            } : undefined,
            async credential(destination) {
                if ('savedKey' in host && host.savedKey !== secretKey(destination)) throw Error('Assignment changed.');
                if (destination.kind === 'aca') {
                    const saved = isSandbox(host) ? host.identity : undefined;
                    if (isSandbox(host) && !saved) throw Error('Missing sandbox identity.');
                    const identity = saved ?? context.globalState.get<SignIn>(accountKey, {});
                    if (identity.provider === 'azureCli') {
                        source = 'Azure CLI';
                        log('Checking Azure CLI for ' + destination.network + ' ACA ingress.');
                        token = await azureCli(identity, signal, () => { log(cliHelp); disconnect(); });
                    } else {
                        log('Requesting a VS Code Microsoft session for ' + destination.network + ' ACA ingress.');
                        const expected = saved?.provider !== 'azureCli' ? saved?.account : undefined;
                        if (saved && !expected?.id) throw Error('Missing Microsoft account.');
                        token = await microsoft(vscode, signal, disconnect, identity, expected);
                    }
                }
                if ('savedKey' in host) {
                    const saved = await context.secrets.get(secretKey(destination));
                    if (!saved) throw Error('Reimport the assignment.');
                    log('Using saved Agent Host key from VS Code Secret Storage.');
                    return saved;
                }
                return readCredential(vscode, context.secrets, destination, host.credentialFile);
            },
            async accessToken(request) {
                if (!token) throw Error();
                const value = await token(request);
                log('Received an ACA access token from ' + source + '.');
                return value;
            },
            log(event) {
                if (event === 'connected') log('Connected to Agent Host.');
                else {
                    log('Connection failed. Check network access, sign-in and the host key.');
                    output.show(true);
                }
            }
        });
        void bridge.closed.then(disconnect);
        return bridge.url;
    }

    function trustedGateway() {
        const config = vscode.workspace.getConfiguration(namespace).inspect('openShell');
        const installed = context.extension?.packageJSON?.remoteAhpEnterprise;
        if (config?.workspaceValue !== undefined || config?.workspaceFolderValue !== undefined ||
            (installed !== undefined && config?.globalValue !== undefined && !isDeepStrictEqual(installed, config.globalValue))) throw Error();
        return gateway(installed === undefined ? config?.globalValue : installed);
    }

    async function openShell(signal: AbortSignal, disconnect: () => void) {
        let endpoint;
        try { endpoint = trustedGateway(); }
        catch {
            void vscode.window.showErrorMessage('Set ' + namespace + '.openShell in User Settings using the gateway host, tenant, clientId and apiId supplied by your platform team. Remove any workspace overrides.');
            return;
        }
        const { host, tenant, clientId, apiId } = endpoint;
        const getToken = await microsoft(vscode, signal, disconnect, { tenant, clientId }, undefined, 'api://' + apiId + '/Sandbox.Use');
        const bearerToken: TokenProvider = async request => {
            const token = await getToken(request);
            if (!isDeepStrictEqual(endpoint, trustedGateway())) throw Error();
            return token;
        };
        status.text = '$(sync~spin) Preparing personal OpenShell sandbox…';
        const ready = await prepareSandbox(host, bearerToken, signal, async () => {
            const approve = 'Create Sandbox';
            return await vscode.window.showWarningMessage('Create a billable OpenShell sandbox?', {
                modal: true,
                detail: 'Your organization will provision a personal workspace for the signed-in account. Compute, storage and model calls may incur charges. Disconnecting leaves the workspace running.'
            }, approve) === approve;
        });
        if (!ready) return;
        const bridge = await startBridge({ target: 'wss://' + host + '/ahp', auth: 'bearer' }, {
            signal, bearerToken,
            log: event => log(event === 'connected' ? 'Connected to OpenShell.' : 'OpenShell connection failed.')
        });
        void bridge.closed.then(disconnect);
        log('Open /sandbox/workspace in Agents with manual approvals.');
        return bridge.url;
    }

    async function connect(selected?: Host | 'openshell') {
        if (busy || stop || operation) {
            void vscode.window.showInformationMessage('Disconnect the current Remote - AHP bridge first.');
            return;
        }
        busy = true;
        try {
            const issue = client.check?.();
            if (issue) {
                void vscode.window.showErrorMessage(issue);
                return;
            }
            const config = vscode.workspace.getConfiguration(namespace);
            const override = config.get<string>('executable', '');
            if (!selected) {
                const saved = hosts();
                // Keep existing named hosts first when there is no OpenShell configuration.
                const offer = hasOpenShell(context, config) || (!saved.length && !override);
                const mode = offer && policy(context, config);
                selected = await choose(saved, name, client.connectionHint, mode === 'openshell' || mode === 'offer');
            }
            if (!selected) return;
            const controller = new AbortController();
            const { signal } = controller;
            const disconnect = () => {
                if (stop !== disconnect) return;
                stop = undefined;
                controller.abort();
                status.hide();
                log('Bridge stopped.');
            };
            stop = disconnect;
            status.text = '$(sync~spin) ' + name;
            status.show();

            const url = selected === 'openshell' ? await openShell(signal, disconnect) :
                await start(selected, override, signal, disconnect);
            if (!url) return disconnect();
            if (stop !== disconnect) return;
            await client.register(url, signal, log);
            if (stop === disconnect) status.text = '$(remote) ' + name;
        } catch (error) {
            stop?.();
            log(error instanceof NoSandboxCapacity ?
                'No OpenShell capacity is available. Contact your platform team.' :
                selected === 'openshell' ?
                'OpenShell connection cancelled or failed. Check Microsoft sign-in and the gateway settings.' :
                'Connection cancelled or failed. Check the destination, ACA sign-in and the host credential.');
            output.show(true);
        } finally { busy = false; }
    }

    async function manage() {
        if (busy || stop || operation) {
            void vscode.window.showInformationMessage('Disconnect or finish the current operation before managing sandboxes.');
            return;
        }
        const controller = operation = new AbortController();
        let selected;
        try {
            const issue = client.check?.() ?? (vscode.workspace.getConfiguration(namespace).get('executable') ?
                'Clear ' + namespace + '.executable before creating a sandbox.' : undefined);
            selected = await sandboxes(context, configured(), controller, client, issue);
        } catch {
            void vscode.window.showErrorMessage('Could not open Sandboxes. Check the extension storage.');
        } finally { operation = undefined; }
        if (selected && !controller.signal.aborted) await connect(selected);
    }

    context.subscriptions.push(
        vscode.commands.registerCommand(namespace + '.sandboxes', manage),
        // Preserve existing keybindings without offering a duplicate command.
        ...['managedGit', 'enterpriseGit'].map(id => vscode.commands.registerCommand(namespace + '.' + id, async () => {
            if (busy || operation) {
                void vscode.window.showInformationMessage('Finish the current operation before changing Git access.');
                return;
            }
            const controller = operation = new AbortController();
            try { await managedGit(context, namespace, controller.signal); }
            finally { operation = undefined; }
        })),
        vscode.commands.registerCommand(namespace + '.importWorkspace', async () => {
            if (operation) return;
            try { await importWorkspace(context, client.category, sandboxHosts(context).map(host => host.name)); }
            catch { void vscode.window.showErrorMessage('Could not import the workspace. Check the session map and owner-only host.key.'); }
        }),
        vscode.commands.registerCommand(namespace + '.resetSignIn', async () => {
            if (operation) return;
            await context.globalState.update(accountKey, undefined);
            void vscode.window.showInformationMessage('Default restored to VS Code Microsoft sign-in. Existing sandboxes keep their original sign-in method.');
        }),
        vscode.commands.registerCommand(namespace + '.useAzureCli', async () => {
            if (operation || busy) return;
            const check = operation = new AbortController();
            try {
                const identity = await cliAccount(check.signal);
                const action = 'Use Azure CLI';
                const approved = await vscode.window.showWarningMessage('Use Azure CLI for ACA in this profile?', {
                    modal: true,
                    detail: identity.user + '\nTenant ' + identity.tenant + '\nSubscription ' + identity.subscriptionId +
                        '\nApplies to new sandboxes and configured or imported ACA hosts. Existing sandboxes keep their original sign-in method.'
                }, action);
                if (approved !== action) return;
                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification, title: 'Checking Azure CLI access to ACA ingress', cancellable: true
                }, async (_, token) => {
                    const listener = token.onCancellationRequested(() => check.abort());
                    try { await cliToken(identity, ingressScope, check.signal); }
                    finally { listener.dispose(); }
                });
                check.signal.throwIfAborted();
                await context.globalState.update(accountKey, identity);
                void vscode.window.showInformationMessage('Azure CLI selected. ACA ingress token verified. Port access still needs a connection test.');
            } catch {
                if (!check.signal.aborted) void vscode.window.showErrorMessage('Could not select Azure CLI for ACA. ' + cliHelp);
            } finally { operation = undefined; }
        }),
        vscode.commands.registerCommand(namespace + '.checkSignIn', async () => {
            if (operation || busy) return;
            const check = operation = new AbortController();
            try {
                const current = context.globalState.get<SignIn>(accountKey, {});
                const promptId = (prompt: string, value = '') => vscode.window.showInputBox({
                    title: 'Microsoft sign-in for ACA', prompt, value,
                    validateInput: text => !text.trim() || guid.test(text.trim()) ? undefined : 'Enter a GUID.'
                });
                const tenant = await promptId('Azure tenant ID or blank for the default organization', current.tenant);
                if (tenant === undefined) return;
                const clientId = tenant.trim() ? await promptId(
                    'Approved public application client ID or blank for the default VS Code application',
                    current.provider === 'azureCli' ? '' : current.clientId) : '';
                if (clientId === undefined) return;
                const config = { tenant: tenant.trim() || undefined, clientId: clientId.trim() || undefined };
                const token = await microsoft(vscode, check.signal, () => check.abort(), config);
                await token(check.signal);
                await context.globalState.update(accountKey, config);
                void vscode.window.showInformationMessage('Remote - AHP received an ACA ingress token from VS Code. Microsoft sign-in selected. Port access still needs a connection test.');
            } catch (error) {
                const code = error instanceof Error && error.message.match(/\bAADSTS[0-9]+\b/)?.[0];
                void vscode.window.showErrorMessage('Remote - AHP could not confirm Microsoft sign-in for ACA.' +
                    (code ? ' ' + code : '') + (code === 'AADSTS65002' ?
                        ' Microsoft preauthorization is required. If permitted, choose Use Azure CLI for ACA.' :
                        ' Check the Microsoft Authentication output in VS Code.'));
            } finally { check.abort(); operation = undefined; }
        }),
        vscode.commands.registerCommand(namespace + '.connectOpenShell', () => connect('openshell')),
        vscode.commands.registerCommand(namespace + '.connect', () => connect()),
        vscode.commands.registerCommand(namespace + '.disconnect', () => stop?.()),
        vscode.commands.registerCommand(namespace + '.forget', async () => {
            try {
                if (operation) return;
                const host = await choose(hosts(), name, 'Choose the host whose saved credential you want to forget');
                if (!host || host === 'openshell') return;
                if (isSandbox(host)) await forgetSandboxKey(context, host);
                else await forget(context, host);
                void vscode.window.showInformationMessage('Cleared the saved credential. Active connections are unchanged.');
            } catch { void vscode.window.showErrorMessage('Could not clear the credential. Check the host configuration.'); }
        }),
        vscode.commands.registerCommand(namespace + '.log', () => output.show()),
        { dispose() { operation?.abort(); stop?.(); } }, status, output
    );
}
