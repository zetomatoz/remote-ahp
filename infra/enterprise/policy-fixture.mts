import { readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL('policies/' + file, import.meta.url), 'utf8');

// Mirror policy assembly in main.bicep. The readback predicates return different
// failure types during provisioning (boolean) and webhook authorization (owner).
export function assembled(name: 'common' | 'sandbox' | 'connection' | 'webhook' | 'foundryConnection' | 'inference') {
    if (name === 'foundryConnection') return read('connection.xml')
        .replaceAll('remote-ahp-git','remote-ahp-foundry').replaceAll('git-','foundry-')
        .replaceAll('gitVerified','foundryVerified').replace('__VERIFY_GIT__', () => read('verify-delegation.inc'));
    const xml = read(name + '.xml')
        .replace('__WORKSPACE__', () => read('workspace.xml'))
        .replace('__VERIFY_GIT__', () => read('verify-git.xml'))
        .replace('__VERIFY_DELEGATION__', () => read('verify-delegation.inc'));
    if (name === 'connection') return xml;
    return xml.replace('__VERIFY_IDENTITIES__', () => read('verify-identities.inc'))
        .replace('__VERIFY_FOUNDRY__', () => read('verify-foundry.inc'))
        .replaceAll('__DENY__', name === 'webhook' || name === 'inference' ? '""' : 'true')
        .replaceAll('    ', '');
}
