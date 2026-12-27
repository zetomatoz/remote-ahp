// Run with Node 24 using node docs/interactive/export.mts
import { stripTypeScriptTypes } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const destination = new URL('../../dist/', import.meta.url);
const mark = 'data:image/svg+xml,' + encodeURIComponent(read('mark.svg'));
const scripts: string[] = [];
const assets = new URL('dist/', import.meta.url);
mkdirSync(assets, {recursive:true});
const html = read('index.html')
    .replaceAll('"mark.svg"', '"' + mark + '"')
    .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + read('style.css') + '</style>')
    .replace(/    <script defer src="dist\/([a-z]+\.js)"><\/script>\n/g, (_, file: string) => {
        const js = stripTypeScriptTypes(read(file.replace(/\.js$/, '.ts')));
        writeFileSync(new URL(file, assets), js);
        scripts.push('<script>\n' + js + '</script>');
        return '';
    })
    .replace('</body>', () => scripts.join('\n') + '\n</body>');
if (!scripts.length || html.includes('<script defer src=')) throw Error('Walkthrough scripts missing from export');
mkdirSync(destination, {recursive:true});
writeFileSync(new URL('remote-ahp-guide.html', destination), html);
