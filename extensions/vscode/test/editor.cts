const assert = require('node:assert/strict');
const {resolve} = require('node:path');
const {tmpdir} = require('node:os');

function loadExtension(insiders: boolean) {
    const extracted = insiders ? process.env.REMOTE_AHP_INSIDERS_EXTENSION : process.env.REMOTE_AHP_EXTENSION;
    const root = extracted || resolve(__dirname, '..');
    const folder = process.env.REMOTE_AHP_SOURCE ? 'dist' : 'out';
    const entry = require.resolve(resolve(root, folder, insiders && !extracted ? 'insiders' : 'extension'));
    delete require.cache[entry];
    delete require.cache[require.resolve(resolve(root, folder, 'registry'))];
    for (const adapter of ['aca', 'managed']) {
        delete require.cache[require.resolve(resolve(root,folder,'sandboxes',adapter))];
    }
    if (process.env.REMOTE_AHP_SOURCE) {
        // Each test injects its own VS Code instance into the unbundled modules.
        for (const file of ['client','importWorkspace','sandboxes','sandboxAdapters','sandboxes/signIn']) delete require.cache[require.resolve(resolve(root,'dist',file))];
    }
    return require(entry).activate;
}

function adapter(t: import('node:test').TestContext, insiders = false, additional = []) {
    const prefix = insiders ? 'remoteAhpInsiders' : 'remoteAhp';
    const commands: Record<string, () => Promise<void>> = {}, state = new Map(), secrets = new Map(), config = {}, workspaceConfig = {};
    const messages: string[] = [], inputs: string[] = [], choices: number[] = [];
    const noop = () => {};
    const log = value => { messages.push(value); };
    const editor = {
        authentication: {}, StatusBarAlignment:{Left:0},
        env:{appRoot:tmpdir(),appName:insiders ? 'Code - Insiders' : 'Code'}, chat:{},
        commands:{ registerCommand(id,fn) { commands[id] = fn; } },
        workspace:{ isAgentManaged:insiders, getConfiguration: section => {
            assert.ok(section === 'chat' || section === prefix);
            return {
                get:(key,fallback) => workspaceConfig[key] ?? config[key] ?? fallback,
                inspect:key => ({ globalValue:config[key], workspaceValue:workspaceConfig[key] })
            };
        } },
        window:{
            createOutputChannel: () => ({info:log,show:noop}),
            createStatusBarItem: () => ({show:noop,hide:noop}),
            showInformationMessage: (text, options, action) => { log(text); return action; },
            showErrorMessage: log,
            showQuickPick: items => items[choices.shift() ?? 0],
            showInputBox(options) {
                const value = inputs.shift();
                if (value !== undefined && options.validateInput) assert.equal(options.validateInput(value),undefined);
                return value;
            }
        }
    };
    const loader = require('node:module');
    const load = loader._load;
    t.mock.method(loader,'_load',function(this: unknown, name: string,...args) {
        if (name === 'vscode') return editor;
        const loaded = load.call(this,name,...args);
        // Replace only trusted registration metadata in the Node test process.
        if (name === './registry.js' && additional.length) {
            return {...loaded, registry: loaded.createRegistry(additional)};
        }
        return loaded;
    });
    const activate = loadExtension(insiders);
    const subscriptions = [];
    const context = {
        subscriptions, globalState:{ keys:()=>[...state.keys()],get:(k,v)=>state.get(k) ?? v,
            update:(k,v)=>v===undefined?state.delete(k):state.set(k,v) },
        secrets:{ get:k=>secrets.get(k), store:(k,v)=>secrets.set(k,v), delete:k=>secrets.delete(k) }
    };
    activate(context);
    t.after(() => { for (const item of subscriptions) item?.dispose?.(); });
    return {run: id => commands[prefix+'.'+id](), editor, inputs, choices, config, workspaceConfig, messages, secrets, state, subscriptions,
        context, reload: () => loadExtension(insiders)(context)};
}

module.exports = { adapter, loadExtension };
