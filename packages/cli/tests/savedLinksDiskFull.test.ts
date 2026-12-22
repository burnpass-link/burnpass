import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        mkdir: async (path: string, options?: object) => {
            if (String(path).includes('full-disk')) {
                throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
            }

            return original.mkdir(path, options);
        },
    };
});

const { createSavedLinks } = await import('../src/savedLinks.ts');

test('a full disk while creating the BurnPass folder says the disk is full', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'full-disk-')), 'burnpass', 'links.json');

    await expect(createSavedLinks(path).ensureCanBeUsed()).rejects.toThrow('because the disk is full');
});
