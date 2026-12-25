// Add three fixed, operator-approved egress transitions to the existing authenticated pilot.
// A developer can never select a hostname, a secret, a policy, or a replacement sandbox.
import { strict as assert } from 'node:assert';
import { aca, audience, endpoint, gateway, guid, request, tag, tenant, version } from './lab.mts';
import { fixturePolicy } from './git-policy.mts';

const [id, fixture, owner, disk, modeFlag] = process.argv.slice(2);
assert(modeFlag === undefined || modeFlag === '--entra-fixture');
const delegated = modeFlag === '--entra-fixture';
assert([id, fixture, owner, disk].every((v) => guid.test(v)) && id !== fixture);
for (const sandbox of [id, fixture]) {
    const vm = await aca('sandboxes/' + sandbox);
    assert(
        vm.id === sandbox &&
            vm.state === 'Running' &&
            vm.labels['remote-ahp'] === tag &&
            vm.labels.tenant === tenant &&
            vm.labels.owner === owner
    );
    if (sandbox === id) {
        assert(vm.sourcesRef.diskImage.id === disk && !vm.sourcesRef.diskImage.isPublic);
        const image = await aca('diskimages/' + disk);
        assert.equal(image.labels.name, 'ahphost' + tag);
    } else assert.equal(vm.labels.role, 'git-fixture');
}
const put = (path: string, properties: object) =>
    request(gateway + '/apis/pilot/operations/' + path + '?api-version=2024-05-01', 'PUT', { properties });
for (const mode of ['close', 'read', 'write']) {
    const operation = 'git-' + mode;
    const rule =
        mode === 'close' ? { defaultAction: 'Deny' } : fixturePolicy(fixture, tag, mode === 'write', delegated);
    const policy = `<policies><inbound>
        <base/>
        <choose>
          <when condition='@(!context.Variables.ContainsKey("verified") || (string)context.Variables["owner"] != "${owner}" || (string)context.Variables["sid"] != "${id}")'>
            <return-response><set-status code="404" reason="Not found"/></return-response>
          </when>
        </choose>
        <send-request mode="new" response-variable-name="egress" timeout="12" ignore-error="false">
            <set-url>${endpoint}/sandboxes/${id}/egresspolicy${version}</set-url>
            <set-method>POST</set-method>
            <set-header name="Content-Type" exists-action="override"><value>application/json</value></set-header>
            <set-body>${JSON.stringify(rule)}</set-body>
            <authentication-managed-identity resource="${audience}"/>
        </send-request>
        <choose><when condition='@(((IResponse)context.Variables["egress"]).StatusCode != 200)'>
            <return-response><set-status code="502" reason="Policy rejected"/></return-response>
        </when></choose>
        <return-response><set-status code="204" reason="Updated"/></return-response>
    </inbound><backend><base/></backend><outbound><base/></outbound><on-error><base/></on-error></policies>`;
    await put(operation, {
        displayName: operation,
        method: 'POST',
        urlTemplate: '/sandboxes/{id}/git/' + mode,
        templateParameters: [{ name: 'id', type: 'string', required: true }]
    });
    await put(operation + '/policies/policy', { format: 'xml', value: policy });
    console.log('Bound', operation, 'to', id);
}
