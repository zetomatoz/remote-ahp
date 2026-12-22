import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import type { Assignment, Ownership } from '@remote-ahp/aca-provisioning';
import { DemoError, guid, names, requireThat, type RecordData } from './azure.js';

async function directory(path: string) {
    const stat = await lstat(path);
    requireThat(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077),
        'Demo state must be private to this user.');
}

export async function lockState(root: string) {
    await mkdir(root, { mode: 0o700, recursive: true });
    await directory(root);
    try { return await lockfile.lock(root, { lockfilePath: join(root, 'operator.lock') }); }
    catch { throw new DemoError('Demo already running or locked. After a crash wait ten seconds and retry.'); }
}

const fileOptions = { mode: 0o600, flag: 'wx' };

export async function load(root: string): Promise<RecordData | undefined> {
    const path = join(root, 'active.json');
    if (!(await readdir(root)).includes('active.json')) return;
    const stats = await lstat(path);
    requireThat(stats.isFile() && !(stats.mode & 0o077) && stats.uid === process.getuid?.(), 'Invalid recovery file.');
    const record = JSON.parse(await readFile(path, 'utf8'));
    names(record);
    return record;
}

// Retain the existing active.json and sandbox.id layout so "down" can recover older runs.
export function journal(root: string, record: RecordData) {
    const { group } = names(record);
    const path = join(root, 'active.json');
    const work = join(root, record.owner.slice(0, 12));
    const prefix = record.private ? 'private-' : 'public-';
    let session: string;

    async function begin() {
        await mkdir(work, { mode: 0o700 });
        try {
            const pending = join(work, 'pending.json');
            await writeFile(pending, JSON.stringify(record), fileOptions);
            await rename(pending, path);
        } catch (error) {
            await rm(work, { recursive: true });
            throw error;
        }
    }

    async function checkpoint(owner: Readonly<Ownership>) {
        requireThat(/^(public|private)-[a-f0-9]{12}$/.test(owner.label) && owner.label.startsWith(prefix),
            'Unexpected sandbox label.');
        const folder = join(work, 'ahp-' + owner.label);
        if (!owner.sandboxId) {
            await mkdir(folder, { mode: 0o700 });
            session = folder;
        } else {
            requireThat(session === folder && guid.test(owner.sandboxId), 'Invalid sandbox checkpoint.');
            const pending = join(folder, 'pending.id');
            await writeFile(pending, owner.sandboxId, fileOptions);
            await rename(pending, join(folder, 'sandbox.id'));
        }
    }

    async function recover() {
        if (!(await readdir(root)).includes(record.owner.slice(0, 12))) return;
        await directory(work);
        const folders = (await readdir(work)).filter(name => name.startsWith('ahp-'));
        if (!folders.length) return;
        const label = folders[0].slice(4);
        requireThat(folders.length === 1 && /^(public|private)-[a-f0-9]{12}$/.test(label) &&
            label.startsWith(prefix), 'Unexpected sandbox session directory.');
        session = join(work, folders[0]);
        await directory(session);
        await forget();
        const owner: Ownership = { ...group, label };
        if ((await readdir(session)).includes('sandbox.id')) {
            owner.sandboxId = (await readFile(join(session, 'sandbox.id'), 'utf8')).trim();
            requireThat(guid.test(owner.sandboxId), 'Invalid recorded sandbox ID.');
        }
        return owner;
    }

    async function saveKey(_entry: Assignment, key: string) {
        await writeFile(join(session, 'host.key'), key, fileOptions);
    }
    async function publish(entry: Assignment) {
        const map = join(session, 'sessions.json');
        await writeFile(map, JSON.stringify({ demo: entry }), fileOptions);
        return map;
    }
    async function forget() {
        await rm(join(session, 'host.key'), { force: true });
    }
    async function complete() {
        await rm(work, { recursive: true, force: true });
        await rm(path);
    }
    return { begin, checkpoint, saveKey, publish, recover, forget, complete };
}
