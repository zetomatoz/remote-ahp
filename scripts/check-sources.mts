import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';

// Check the checkout as well as the index so the rule works before staging renames.
const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8'
}).split('\0');
for (const path of paths) {
    if (/\.[cm]?jsx?$/i.test(path) && lstatSync(path, {throwIfNoEntry: false})) {
        console.error(`Use TypeScript for ${path} and generate JavaScript in an ignored build directory.`);
        process.exitCode = 1;
    }
}
