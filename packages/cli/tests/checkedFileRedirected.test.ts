import { mkdir, mkdtemp, readFile, realpath as realRealpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

const redirect = vi.hoisted(() => ({ to: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        realpath: async (path: string) => (redirect.to === '' ? original.realpath(path) : redirect.to),
    };
});

const { saveToCheckedFile } = await import('../src/checkedFile.ts');

test('a file found at the checked path that is not the one just created is never removed', async () => {
    const folder = await realRealpath(await mkdtemp(join(tmpdir(), 'burnpass-redirect-')));
    await mkdir(join(folder, 'outside'));
    await writeFile(join(folder, 'outside', 'precious.txt'), 'keep me');
    redirect.to = join(folder, 'outside', 'precious.txt');

    await expect(
        saveToCheckedFile(join(folder, 'new.txt'), 'sk_live_51Hx', () => {
            throw new Error('outside the folders');
        }),
    ).rejects.toThrow('outside the folders');
    redirect.to = '';

    expect(await readFile(join(folder, 'outside', 'precious.txt'), 'utf8')).toBe('keep me');
});
