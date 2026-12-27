import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const packages = {
    production: ['packages/remote-ahp', 'extensions/vscode'],
    demo: ['packages/sandboxes', 'packages/aca-provisioning', 'demos/vscode-aca']
};
type Scope = keyof typeof packages | 'overall';

export function modules(text: string, expected: string[]) {
    const records = text.replaceAll('\\', '/').split('end_of_record').filter(record => record.trim());
    if (records.length !== expected.length) throw Error('Missing or unexpected coverage module.');
    return expected.map(path => {
        const matches = records.filter(record => record.split(/\r?\n/).some(line =>
            line === 'SF:' + path || (line.startsWith('SF:') && line.endsWith('/' + path))));
        if (matches.length !== 1) throw Error('Missing or duplicate coverage for ' + path);
        const record = matches[0];
        function count(field: string) {
            const value = record.match(new RegExp('^' + field + ':(\\d+)\\r?$', 'm'));
            if (!value) throw Error('Missing coverage count for ' + path);
            return Number(value[1]);
        }
        const lh = count('LH'), lf = count('LF'), bh = count('BRH'), bf = count('BRF');
        if (lf === 0 || lh > lf || bh > bf) throw Error('Invalid coverage counts for ' + path);
        const missed = [...record.matchAll(/^DA:(\d+),0\r?$/gm)].map(match => Number(match[1]));
        return { path, lh, lf, bh, bf, missed };
    });
}

type Metrics = ReturnType<typeof modules>;

export function checks(client: Metrics, demo: Metrics, scope?: Scope) {
    const results: { text: string; ok: boolean }[] = [];
    function gate(name: Scope, files: Metrics, floor: number, measure: 'lines' | 'branches' = 'lines') {
        if (scope && scope !== name) return;
        const sum = (field: 'lh' | 'lf' | 'bh' | 'bf') => files.reduce((n, file) => n + file[field], 0);
        const hit = sum(measure === 'lines' ? 'lh' : 'bh');
        const total = sum(measure === 'lines' ? 'lf' : 'bf');
        const percentage = (100 * hit / Math.max(total, 1)).toFixed(2);
        results.push({ text: `${name} ${measure} ${hit}/${total} (${percentage}%, minimum ${floor}%)`,
            ok: total > 0 && hit * 100 >= total * floor });
    }
    gate('production', client, 95);
    gate('production', client, 90, 'branches');
    gate('demo', demo, 85);
    gate('overall', [...client, ...demo], 90);
    return results;
}

function report(directory: string, scope?: Scope) {
    function read(name: keyof typeof packages) {
        const files = packages[name].flatMap(base => readdirSync(base + '/src', { recursive: true, encoding: 'utf8' })
            .filter(file => file.endsWith('.ts'))
            .map(file => base + '/dist/' + file.replaceAll('\\', '/').replace(/\.ts$/, '.js')));
        return modules(readFileSync(join(directory, name + '.lcov'), 'utf8'), files);
    }
    const client = scope === 'demo' ? [] : read('production');
    const demo = scope === 'production' ? [] : read('demo');
    for (const { text, ok } of checks(client, demo, scope)) {
        console.log(text);
        if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + text + '\n');
        if (!ok) process.exitCode = 1;
    }
    if (demo.length) {
        const rows = demo.map(({ path, lh, lf, missed }) =>
            `<tr><td>${path}</td><td>${lh}/${lf}</td><td>${missed.join(', ') || '—'}</td></tr>`);
        mkdirSync(join(directory, 'demo'), { recursive: true });
        writeFileSync(join(directory, 'demo/index.html'), `<!doctype html><meta charset="utf-8">
<title>Remote AHP provisioning coverage</title>
<style>body{font:16px system-ui;margin:3rem}th,td{padding:.6rem;border-bottom:1px solid #ccc;text-align:left}</style>
<h1>Provisioning and demo coverage</h1><table><tr><th>Compiled module</th><th>Lines hit</th><th>Uncovered lines</th></tr>
${rows.join('\n')}</table>`);
    }
}

if (import.meta.main) {
    const [directory, option, scope, ...extra] = process.argv.slice(2);
    if (!directory || extra.length || (option !== undefined &&
        (option !== '--scope' || !['production', 'demo', 'overall'].includes(scope)))) {
        throw Error('Usage: node scripts/coverage-report.mts DIRECTORY [--scope production|demo|overall]');
    }
    report(directory, scope as Scope | undefined);
}
