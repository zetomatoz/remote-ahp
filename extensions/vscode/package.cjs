const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { version } = require('./package.json');

// Build on a matching runner so the binary can be exercised before packaging.
const target = process.platform + '-' + process.arch;
const rid = {
    'darwin-arm64': 'osx-arm64',
    'win32-x64': 'win-x64',
    'linux-x64': 'linux-x64',
    'linux-arm64': 'linux-arm64'
}[target];
if (!rid || (process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime))
    throw Error('Unsupported NativeAOT build host: ' + target);

const native = join(__dirname, 'out', 'native');
const dist = resolve(__dirname, '../../dist');
const vsix = join(dist, 'remote-ahp-' + version + '-' + target + '.vsix');
const name = process.platform === 'win32' ? 'remote-ahp.exe' : 'remote-ahp';
const publish = mkdtempSync(join(tmpdir(), 'remote-ahp-native-'));
const run = (exe, args) => execFileSync(exe, args, { cwd: __dirname, stdio: 'inherit' });

try {
    run('dotnet', ['publish', '../../src/RemoteAHP', '-c', 'Release', '-r', rid,
        '-p:PublishAot=true', '-p:EnableAzureBroker=false', '-o', publish]);
    // Stage only this platform's executable. Never ship symbols or a stale binary.
    rmSync(native, { recursive: true, force: true });
    mkdirSync(native, { recursive: true });
    copyFileSync(join(publish, name), join(native, name));
    copyFileSync(resolve(__dirname, '../../NOTICE'), join(native, 'NOTICE'));
    execFileSync('dotnet', ['test', '--project', '../../tests/RemoteAHP.IntegrationTests'], {
        cwd: __dirname, stdio: 'inherit',
        env: { ...process.env, REMOTE_AHP_EXE: join(native, name), REMOTE_AHP_BROKER: '0' }
    });
    mkdirSync(dist, { recursive: true });
    run(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package',
        '--no-dependencies', '--target', target,
        '--baseContentUrl', 'https://github.com/zetomatoz/remote-ahp/blob/main/extensions/vscode/',
        '--baseImagesUrl', 'https://raw.githubusercontent.com/zetomatoz/remote-ahp/main/extensions/vscode/',
        '--out', vsix]);
} finally {
    rmSync(publish, { recursive: true, force: true });
}
