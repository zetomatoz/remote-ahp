// Compatibility for clients built against the original Azure adapter and its flat Git API.
import { ManagedClient, type ManagedRecovery } from './managed.js';
export { managedTarget as enterpriseTarget, type ManagedTarget as EnterpriseTarget,
    type ManagedProfile as EnterpriseProfile, type ManagedRecovery as EnterpriseRecovery } from './managed.js';

export class EnterpriseClient extends ManagedClient {
    gitStatus(signal: AbortSignal) { return this.credentials.status(signal); }
    login(signal: AbortSignal) { return this.credentials.login(signal); }
    confirm(code: string, signal: AbortSignal) { return this.credentials.confirm(code,signal); }
    grant(record: ManagedRecovery, mode: 'read'|'write'|'close', signal: AbortSignal) {
        return this.egress.grant(record,mode,signal);
    }
}
