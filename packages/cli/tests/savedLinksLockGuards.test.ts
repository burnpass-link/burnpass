import { mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

const hooks = vi.hoisted(() => ({
    afterClaimCreated: null as ((lockPath: string) => Promise<void>) | null,
    afterTemporaryFileWritten: null as ((lockPath: string) => Promise<void>) | null,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        mkdir: async (path: string, options?: object) => {
            const made = await original.mkdir(path, options as never);
            const hook = String(path).includes('.claim-') ? hooks.afterClaimCreated : null;

            if (hook) {
                hooks.afterClaimCreated = null;
                await hook(String(path).split('.claim-')[0]);
            }

            return made;
        },
        writeFile: async (path: string, contents: string, options?: object) => {
            await original.writeFile(path, contents, options);

            const isTemporaryFile = String(path).endsWith('.tmp');

            const shouldRunHook = isTemporaryFile && hooks.afterTemporaryFileWritten !== null;

            if (shouldRunHook) {
                await hooks.afterTemporaryFileWritten!(String(path).replace(/\.[0-9a-f]{8}\.tmp$/, '.lock'));
            }
        },
    };
});

const { createSavedLinks } = await import('../src/savedLinks.ts');

const STALE_LOCK_MS = 250;

const saveRequestIn = async (folder: string) => {
    const path = join(folder, 'links.json');

    await createSavedLinks(path, { staleLockMs: STALE_LOCK_MS }).secretRequests.save('abc', {
        origin: 'https://burnpass.link',
        replyLink: 'reply-link',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    return path;
};

test('a lock that was replaced after it was found stale is not removed', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-replaced-'));
    const aMinuteAgo = new Date(Date.now() - 60_000);
    await writeFile(join(folder, 'links.json.lock'), 'a run that is gone');
    await utimes(join(folder, 'links.json.lock'), aMinuteAgo, aMinuteAgo);
    hooks.afterClaimCreated = (lockPath) => writeFile(lockPath, 'a run that just took over');
    const startedAt = Date.now();

    const path = await saveRequestIn(folder);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(STALE_LOCK_MS - 50);
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')).secretRequests)).toEqual(['abc']);
    expect((await readdir(folder)).sort()).toEqual(['links.json']);
});

test('a save that keeps losing its lock stops with a message instead of pretending it saved', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-lost-again-'));
    const path = join(folder, 'links.json');
    await writeFile(path, '{"secrets":{},"secretRequests":{}}');
    hooks.afterTemporaryFileWritten = (lockPath) => writeFile(lockPath, 'someone else');

    const failure = await saveRequestIn(folder).then(
        () => null,
        (error: Error) => error,
    );
    hooks.afterTemporaryFileWritten = null;

    expect(failure?.message).toBe(`Can't write to ${path} because another BurnPass command is using it. Try again.`);
    expect(await readFile(path, 'utf8')).toBe('{"secrets":{},"secretRequests":{}}');
    expect((await readdir(folder)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
}, 30_000);
