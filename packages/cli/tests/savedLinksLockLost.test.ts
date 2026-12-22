import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

const lockWhenRenamed = vi.hoisted(() => ({ seen: [] as (string | null)[], hasTakenOver: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        writeFile: async (path: string, contents: string, options?: object) => {
            await original.writeFile(path, contents, options);

            const isFirstTemporaryFile = String(path).endsWith('.tmp') && !lockWhenRenamed.hasTakenOver;

            if (isFirstTemporaryFile) {
                lockWhenRenamed.hasTakenOver = true;
                await original.writeFile(`${String(path).replace(/\.[0-9a-f]{8}\.tmp$/, '')}.lock`, 'someone else');
            }
        },
        rename: async (from: string, to: string) => {
            lockWhenRenamed.seen.push(await original.readFile(`${to}.lock`, 'utf8').catch(() => null));

            return original.rename(from, to);
        },
    };
});

const { createSavedLinks } = await import('../src/savedLinks.ts');

test('a save whose lock was taken over waits for the lock again before it writes, and leaves the other lock alone', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'burnpass-lost-'));
    const path = join(folder, 'links.json');
    await writeFile(path, '{"secrets":{},"secretRequests":{}}');

    const startedAt = Date.now();
    await createSavedLinks(path, { staleLockMs: 200 }).secretRequests.save('abc', {
        origin: 'https://burnpass.link',
        replyLink: 'reply-link',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(150);
    expect(lockWhenRenamed.seen).toHaveLength(1);
    expect(lockWhenRenamed.seen[0]).not.toBe('someone else');
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')).secretRequests)).toEqual(['abc']);
    expect(await readdir(folder)).toEqual(['links.json']);
});
