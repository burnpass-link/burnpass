import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vite-plus/test';

const writes = vi.hoisted(() => ({
    failure: null as { code: string; isCutShort: boolean } | null,
    isLockWriteFailing: false,
    isLockCreateFailing: false,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        open: async (path: string, flags: string, mode?: number) => {
            const isLockFile = String(path).endsWith('.lock');

            const shouldFailCreate = writes.isLockCreateFailing && isLockFile;
            const shouldFailWrite = writes.isLockWriteFailing && isLockFile;

            if (shouldFailCreate) {
                throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
            }

            const file = await original.open(path, flags, mode);

            if (shouldFailWrite) {
                file.writeFile = async () => {
                    throw Object.assign(new Error('write failed'), { code: 'ENOSPC' });
                };
            }

            return file;
        },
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
    writes.isLockWriteFailing = false;
    writes.isLockCreateFailing = false;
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

test('a full disk while creating the lock gets the disk-full message and leaves no empty lock behind', async () => {
    writes.isLockWriteFailing = true;

    await expect(saveSecret()).rejects.toThrow(`Can't write to ${path} because the disk is full.`);

    expect(await readdir(folder)).toEqual(['links.json']);
});

test('a full disk when the lock cannot even be created gets the disk-full message', async () => {
    writes.isLockCreateFailing = true;

    await expect(saveSecret()).rejects.toThrow(`Can't write to ${path} because the disk is full.`);

    expect(await readdir(folder)).toEqual(['links.json']);
});
