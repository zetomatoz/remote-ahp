import { strict as assert } from 'node:assert';
import { aca, profile, tag, guid, waitFor } from './lab.mts';

const builder =
    process.argv[2] ||
    (
        await aca('sandboxes', 'POST', {
            ...profile,
            labels: { ...profile.labels, role: 'builder' },
            sourcesRef: { diskImage: { name: 'azure-dev', isPublic: true } }
        })
    ).id;
assert(guid.test(builder));
console.log('Builder', builder);
const path = 'sandboxes/' + builder;
await waitFor(async () => {
    const vm = await aca(path);
    assert.equal(vm.labels?.['remote-ahp'], tag);
    assert.equal(vm.labels?.role, 'builder');
    return vm.state === 'Running';
});
const result = await aca(path + '/executeShellCommand', 'POST', {
    command: `set -eu
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
dotnet --version
test -x /usr/local/share/dotnet/dotnet
mkdir -p /opt/ahp
cd /opt/ahp
dotnet new web -n Probe --no-restore --force
cd Probe
sed -i '1i var marker = Guid.NewGuid().ToString();' Program.cs
sed -i 's/"Hello World!"/marker/g' Program.cs
grep -q '=> marker' Program.cs
mkdir -p /opt/ahp/empty
dotnet publish -o /opt/ahp/bin --source /opt/ahp/empty -p:NuGetAudit=false
test -r /opt/ahp/bin/Probe.dll`
});
console.log(result.stdout, result.stderr);
assert.equal(result.exitCode, 0);
const disk = (await aca(path + '/commit', 'POST', { labels: { ...profile.labels, name: 'ahpdotnet' + tag } }))
    .diskImage;
assert(guid.test(disk.id));
console.log('Disk', disk.id);
await waitFor(async () => {
    const image = await aca('diskimages/' + disk.id);
    assert.equal(image.labels?.['remote-ahp'], tag);
    assert.notEqual(image.status.state, 'Failed');
    return image.status.state === 'Ready';
}, 180);
console.log('Ready', disk.id);
await aca(path, 'DELETE');
