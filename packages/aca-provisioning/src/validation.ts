export const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function check(condition: unknown): asserts condition {
    if (!condition) throw Error('Unexpected provisioning configuration or response.');
}
