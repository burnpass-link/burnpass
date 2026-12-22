import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vite-plus/test';

const writes = vi.hoisted(() => ({ failure: null as { code: string; isCutShort: boolean } | null }));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        writeFile: async (path: string, contents: string, options?: object) => {
            const failure = String(path).endsWith('.tmp') ? writes.failure : null;

            if (!failure) {
                return original.writeFile(path, contents, options);
            }

            if (failure.isCutShort) {
                await original.writeFile(path, String(contents).slice(0, 10), options);
            }

            throw Object.assign(new Error('write failed'), { code: failure.code });
        },
    };
});

const { createSavedLinks } = await import('../src/savedLinks.ts');

let folder: string;
let path: string;

beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'burnpass-disk-'));
    path = join(folder, 'links.json');
    writes.failure = null;
    await mkdir(folder, { recursive: true });
    await writeFile(path, '{"secrets":{},"secretRequests":{}}');
});

const saveSecret = () =>
    createSavedLinks(path).secrets.save('abc', {
        origin: 'https://burnpass.link',
        manageToken: 'manage-token-9f3a',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

test('a full disk while writing the saved links gets its own message', async () => {
    writes.failure = { code: 'ENOSPC', isCutShort: true };

    await expect(saveSecret()).rejects.toThrow(`Can't write to ${path} because the disk is full.`);
});

test('a failed write to the saved links leaves the old file and no temporary file holding tokens', async () => {
    writes.failure = { code: 'ENOSPC', isCutShort: true };

    await saveSecret().catch(() => undefined);

    expect(await readFile(path, 'utf8')).toBe('{"secrets":{},"secretRequests":{}}');
    expect(await readdir(folder)).toEqual(['links.json']);
});

test('any other failed write to the saved links is reported as a permissions problem', async () => {
    writes.failure = { code: 'EIO', isCutShort: false };

    await expect(saveSecret()).rejects.toThrow(
        `Can't write to ${path}. Check the permissions of the file and its folder, then try again.`,
    );
});
