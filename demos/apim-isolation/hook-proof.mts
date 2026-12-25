// Optional proof of the webhook caller in a tenant without an APIM API registration.
// The only group secret in this mode is an APIM subscription key scoped to the lab API.
// This key never authenticates to Git. Keep it inaccessible to guest and developer roles.
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { aca, endpoint, request, tag, version } from './lab.mts';
import { checkGateway, control } from './hook-manager.mts';

const [mode] = process.argv.slice(2);
const path = 'secrets/hook-' + tag;
const subscription = '/subscriptions/proxy-' + tag;
await checkGateway();
if (mode === 'remove') {
    await control(subscription, 'DELETE', undefined, [200, 202, 204, 404]);
    await request(endpoint + '/' + path + version, 'DELETE', undefined, [200, 204, 404]);
    await request(endpoint + '/' + path + '/keys' + version, 'GET', undefined, [404]);
} else if (mode === 'create') {
    const api = await control('/apis/pilot');
    assert(api.properties.displayName === 'Git decision ' + tag && api.properties.subscriptionRequired);
    await control(subscription, 'GET', undefined, [404]);
    await request(endpoint + '/' + path + '/keys' + version, 'GET', undefined, [404]);
    const proof = randomBytes(32).toString('hex');
    await control(subscription, 'PUT', {
        properties: {
            scope: '/apis/pilot',
            displayName: 'Proxy ' + tag,
            state: 'active',
            allowTracing: false,
            primaryKey: proof
        }
    });
    try {
        await aca(path, 'PUT', { values: { proof } });
    } catch {
        await control(subscription, 'DELETE');
        throw Error('Failed to configure the webhook proof.');
    }
    const sub = await control(subscription);
    assert(sub.properties.allowTracing !== true && sub.properties.scope.endsWith('/apis/pilot'));
    assert.deepEqual((await aca(path + '/keys')).keys, ['proof']);
} else assert.fail('Specify create or remove.');
console.log('Proxy key operation complete.');
