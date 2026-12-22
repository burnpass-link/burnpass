import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { transformWithOxc } from 'vite-plus';
import { beforeAll, expect, test } from 'vite-plus/test';

import { createSavedLinks } from '../src/savedLinks.ts';

const run = promisify(execFile);

const RUNS_AT_ONCE = 20;
const ROUNDS = 8;
const STALE_LOCK_MS = 400;

const WORKER = `
import { createSavedLinks } from './savedLinks.mjs';

const [path, id] = process.argv.slice(2);
const inAnHour = new Date(Date.now() + 3_600_000).toISOString();

await createSavedLinks(path, { staleLockMs: ${STALE_LOCK_MS} }).secretRequests.save(id, {
    origin: 'https://burnpass.link',
    replyLink: 'reply-link-' + id,
    expiresAt: inAnHour,
});
`;

let workerPath: string;

beforeAll(async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-worker-'));
    for (const name of ['savedLinks', 'savedLinksLock', 'savedLinksMessages', 'inputMessages']) {
        const { code } = await transformWithOxc(
            await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8'),
            `${name}.ts`,
        );

        await writeFile(join(folder, `${name}.mjs`), code.replace(/\.ts(['"])/g, '.mjs$1'));
    }
    workerPath = join(folder, 'worker.mjs');
    await writeFile(workerPath, WORKER);
});

const runRound = async (leaveLockBehind: (lockPath: string) => Promise<void>) => {
    const folder = join(await mkdtemp(join(tmpdir(), 'burnpass-round-')), 'burnpass');
    const path = join(folder, 'links.json');
    await mkdir(folder, { recursive: true });
    await writeFile(path, '{"secrets":{},"secretRequests":{}}');
    await leaveLockBehind(`${path}.lock`);
    const ids = Array.from({ length: RUNS_AT_ONCE }, (_, number) => `request-${number}`);

    await Promise.all(ids.map((id) => run(process.execPath, [workerPath, path, id])));

    return {
        keptIds: Object.keys(JSON.parse(await readFile(path, 'utf8')).secretRequests).sort(),
        ids: ids.sort(),
        filesLeft: (await readdir(folder)).sort(),
    };
};

const expectEveryLinkKept = async (leaveLockBehind: (lockPath: string) => Promise<void>) => {
    for (let round = 0; round < ROUNDS; round++) {
        const { keptIds, ids, filesLeft } = await runRound(leaveLockBehind);

        expect(keptIds).toEqual(ids);
        expect(filesLeft).toEqual(['links.json']);
    }
};

const setLockTime = async (lockPath: string, time: Date) => {
    await writeFile(lockPath, 'a run that is gone');
    await utimes(lockPath, time, time);
};

test('twenty separate processes saving at once keep every link', async () => {
    await expectEveryLinkKept(async () => undefined);
}, 60_000);

test('twenty separate processes finding the same stale lock keep every link', async () => {
    await expectEveryLinkKept((lockPath) => setLockTime(lockPath, new Date(Date.now() - 60_000)));
}, 60_000);

test('twenty separate processes finding a lock dated in the future keep every link', async () => {
    await expectEveryLinkKept((lockPath) => setLockTime(lockPath, new Date(Date.now() + 3_600_000)));
}, 60_000);

test('a lock that stays fresh makes the wait end with a message', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-busy-'));
    const path = join(folder, 'links.json');
    await writeFile(`${path}.lock`, 'a run that is still working');
    const keepFresh = setInterval(() => {
        const now = new Date();
        void utimes(`${path}.lock`, now, now);
    }, 20);

    const startedAt = Date.now();
    const failure = await createSavedLinks(path, { staleLockMs: 5_000, lockWaitLimitMs: 300 })
        .secretRequests.save('abc', {
            origin: 'https://burnpass.link',
            replyLink: 'reply-link',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        })
        .then(
            () => null,
            (error: Error) => error,
        );
    clearInterval(keepFresh);

    expect(failure?.message).toBe(`Can't write to ${path} because another BurnPass command is using it. Try again.`);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
});

test('a stale lock another run has already claimed is left to that run until the claim itself goes stale', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-claim-'));
    const path = join(folder, 'links.json');
    const aMinuteAgo = new Date(Date.now() - 60_000);
    await writeFile(`${path}.lock`, 'a run that is gone');
    await utimes(`${path}.lock`, aMinuteAgo, aMinuteAgo);
    const { ino, mtimeMs } = await stat(`${path}.lock`);
    await mkdir(`${path}.lock.claim-${ino}-${Math.floor(mtimeMs)}`);
    const startedAt = Date.now();

    await createSavedLinks(path, { staleLockMs: 300, lockWaitLimitMs: 5_000 }).secretRequests.save('abc', {
        origin: 'https://burnpass.link',
        replyLink: 'reply-link',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')).secretRequests)).toEqual(['abc']);
    expect((await readdir(folder)).sort()).toEqual(['links.json']);
});

test('a stale lock this user may not remove says it is a permissions problem', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-foreign-lock-'));
    const path = join(folder, 'links.json');
    const lockPath = `${path}.lock`;
    const aMinuteAgo = new Date(Date.now() - 60_000);
    await mkdir(lockPath);
    await writeFile(join(lockPath, 'owner'), 'another user');
    await chmod(lockPath, 0o500);
    await utimes(lockPath, aMinuteAgo, aMinuteAgo);

    await expect(createSavedLinks(path).secrets.forget('abc')).rejects.toThrow(
        `Can't write to ${path}. Check the permissions of the file and its folder, then try again.`,
    );
    expect(await readdir(folder)).toEqual(['links.json.lock']);

    await chmod(lockPath, 0o700);
});
