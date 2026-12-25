// Optional portable copy for sharing. The source index also opens directly from disk.
// Run with Node 24 using node docs/interactive/export.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const destination = new URL('../../dist/', import.meta.url);
const mark = 'data:image/svg+xml,' + encodeURIComponent(read('mark.svg'));
const scripts = [];
const html = read('index.html')
    .replaceAll('"mark.svg"', '"' + mark + '"')
    .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + read('style.css') + '</style>')
    .replace(/    <script defer src="([a-z]+\.js)"><\/script>\n/g, (_, file) => {
        scripts.push('<script>\n' + read(file) + '</script>');
        return '';
    })
    .replace('</body>', () => scripts.join('\n') + '\n</body>');
mkdirSync(destination, {recursive:true});
writeFileSync(new URL('remote-ahp-guide.html', destination), html);
