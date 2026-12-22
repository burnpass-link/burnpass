import { mkdir, mkdtemp, open, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { readCheckedFile, saveToCheckedEnvFile, saveToCheckedFile } from '../src/checkedFile.ts';
import { EnvFileIncompleteError } from '../src/envFile.ts';
import { readSecretFile } from '../src/secretInput.ts';
import { createAllowedFolders } from '../src/mcp/allowedFolders.ts';

let projectFolder: string;
let outsideFolder: string;
let guard: (realPath: string) => void;

beforeEach(async () => {
    const workDirectory = await realpath(await mkdtemp(join(tmpdir(), 'burnpass-checked-')));
    projectFolder = join(workDirectory, 'project');
    outsideFolder = join(workDirectory, 'outside');
    await mkdir(projectFolder);
    await mkdir(outsideFolder);
    guard = (await createAllowedFolders([projectFolder])).guardFor('the path');
});

const swapFolderForLinkOutside = async (name: string) => {
    await symlink(outsideFolder, join(projectFolder, name));
};

test('a new file is created inside the folder and holds the text', async () => {
    await saveToCheckedFile(join(projectFolder, 'key.txt'), 'sk_live_51Hx', guard);

    expect(await readFile(join(projectFolder, 'key.txt'), 'utf8')).toBe('sk_live_51Hx');
});

test('a new file in a folder that became a link outside is refused and not left behind', async () => {
    await swapFolderForLinkOutside('rdir');

    await expect(saveToCheckedFile(join(projectFolder, 'rdir', 'race.txt'), 'sk_live_51Hx', guard)).rejects.toThrow(
        'outside the folders',
    );

    expect(await readdir(outsideFolder)).toEqual([]);
});

test('a new file that became a link to a file outside is refused and the outside file is untouched', async () => {
    await writeFile(join(outsideFolder, 'target.txt'), 'keep me');
    await symlink(join(outsideFolder, 'target.txt'), join(projectFolder, 'race.txt'));

    await expect(saveToCheckedFile(join(projectFolder, 'race.txt'), 'sk_live_51Hx', guard)).rejects.toThrow();

    expect(await readFile(join(outsideFolder, 'target.txt'), 'utf8')).toBe('keep me');
});

test('a .env file that became a link to a file outside is refused and the outside file is untouched', async () => {
    await writeFile(join(outsideFolder, 'target.env'), 'A=1\n');
    await symlink(join(outsideFolder, 'target.env'), join(projectFolder, 'race.env'));

    await expect(saveToCheckedEnvFile(join(projectFolder, 'race.env'), 'K', 'sk_live_51Hx', guard)).rejects.toThrow();

    expect(await readFile(join(outsideFolder, 'target.env'), 'utf8')).toBe('A=1\n');
});

test('a .env file in a folder that became a link outside is refused, leaving an outside file as it was', async () => {
    await writeFile(join(outsideFolder, '.env'), 'A=1\n');
    await swapFolderForLinkOutside('rdir');

    await expect(saveToCheckedEnvFile(join(projectFolder, 'rdir', '.env'), 'K', 'sk_live_51Hx', guard)).rejects.toThrow(
        'outside the folders',
    );

    expect(await readFile(join(outsideFolder, '.env'), 'utf8')).toBe('A=1\n');
});

test('a new .env file in a folder that became a link outside is refused and not left behind', async () => {
    await swapFolderForLinkOutside('rdir');

    await expect(saveToCheckedEnvFile(join(projectFolder, 'rdir', '.env'), 'K', 'sk_live_51Hx', guard)).rejects.toThrow(
        'outside the folders',
    );

    expect(await readdir(outsideFolder)).toEqual([]);
});

test('a .env file inside the folder keeps its other lines and gets the key', async () => {
    await writeFile(join(projectFolder, '.env'), 'A=1\nK=old\n');

    await saveToCheckedEnvFile(join(projectFolder, '.env'), 'K', 'sk_live_51Hx', guard);

    expect(await readFile(join(projectFolder, '.env'), 'utf8')).toBe('A=1\nK=sk_live_51Hx\n');
});

test('a file in a folder that became a link outside is not read', async () => {
    await writeFile(join(outsideFolder, 'id_ed25519'), 'private key');
    await swapFolderForLinkOutside('rdir');

    await expect(readCheckedFile(join(projectFolder, 'rdir', 'id_ed25519'), guard)).rejects.toThrow(
        'outside the folders',
    );
});

test('a file that became a link to a file outside is not read', async () => {
    await writeFile(join(outsideFolder, 'id_ed25519'), 'private key');
    await symlink(join(outsideFolder, 'id_ed25519'), join(projectFolder, 'notes.txt'));

    await expect(readCheckedFile(join(projectFolder, 'notes.txt'), guard)).rejects.toThrow();
});

test('a file inside the folder is read', async () => {
    await writeFile(join(projectFolder, 'notes.txt'), 'staging-db-password');

    expect(await readCheckedFile(join(projectFolder, 'notes.txt'), guard)).toBe('staging-db-password');
});

test('a .env file that became a link to another file inside the folder is not written through the link', async () => {
    await writeFile(join(projectFolder, 'real.env'), 'A=1\n');
    await symlink(join(projectFolder, 'real.env'), join(projectFolder, 'link.env'));

    await expect(saveToCheckedEnvFile(join(projectFolder, 'link.env'), 'K', 'sk_live_51Hx', guard)).rejects.toThrow();

    expect(await readFile(join(projectFolder, 'real.env'), 'utf8')).toBe('A=1\n');
});

test('reading a secret from a file in a folder that became a link outside is refused', async () => {
    await writeFile(join(outsideFolder, 'id_ed25519'), 'private key');
    await swapFolderForLinkOutside('rdir');

    await expect(
        readSecretFile({ kind: 'file', path: join(projectFolder, 'rdir', 'id_ed25519'), guard }),
    ).rejects.toThrow('outside the folders');
});

test('reading one key from a .env file in a folder that became a link outside is refused', async () => {
    await writeFile(join(outsideFolder, '.env'), 'K=private\n');
    await swapFolderForLinkOutside('rdir');

    await expect(
        readSecretFile({ kind: 'envFile', path: join(projectFolder, 'rdir', '.env'), key: 'K', guard }),
    ).rejects.toThrow('outside the folders');
});

afterEach(() => vi.restoreAllMocks());

const failWritesAfterOneCut = async (failuresAfterTheCut: number) => {
    const probe = await open(join(projectFolder, '.probe'), 'w');
    const handlePrototype = Object.getPrototypeOf(probe);
    await probe.close();
    const realWrite = handlePrototype.write;
    let calls = 0;

    vi.spyOn(handlePrototype, 'write').mockImplementation(async function (this: unknown, ...args: unknown[]) {
        calls++;
        const [bytes, offset, , position] = args as [Buffer, number, number, number];

        if (calls === 1) {
            await realWrite.call(this, bytes, offset, 5, position);
            throw new Error('The disk stopped working.');
        }
        if (calls <= 1 + failuresAfterTheCut) {
            throw new Error('The disk stopped working.');
        }

        return realWrite.call(this, ...args);
    });
};

test('a new plain file whose write fails halfway is removed', async () => {
    await failWritesAfterOneCut(0);

    await expect(saveToCheckedFile(join(projectFolder, 'secret.txt'), 'sk_live_51Hx', guard)).rejects.toThrow(
        'The disk stopped working.',
    );

    expect(await readdir(projectFolder)).toEqual(['.probe']);
});

test('a plain file that already exists is not removed or changed when saving to it is refused', async () => {
    await writeFile(join(projectFolder, 'secret.txt'), 'keep me');

    await expect(saveToCheckedFile(join(projectFolder, 'secret.txt'), 'sk_live_51Hx', guard)).rejects.toThrow();

    expect(await readFile(join(projectFolder, 'secret.txt'), 'utf8')).toBe('keep me');
});

test('a new plain file and a new .env file are created readable only by their owner', async () => {
    await saveToCheckedFile(join(projectFolder, 'secret.txt'), 'one', guard);
    await saveToCheckedEnvFile(join(projectFolder, 'new.env'), 'K', 'two', guard);

    expect([
        (await stat(join(projectFolder, 'secret.txt'))).mode & 0o777,
        (await stat(join(projectFolder, 'new.env'))).mode & 0o777,
    ]).toEqual([0o600, 0o600]);
});

test('a shorter value replacing a longer one leaves no tail of the old one', async () => {
    await writeFile(join(projectFolder, '.env'), 'K=a-much-longer-old-value-than-the-new-one\n');

    await saveToCheckedEnvFile(join(projectFolder, '.env'), 'K', 'new', guard);

    expect(await readFile(join(projectFolder, '.env'), 'utf8')).toBe('K=new\n');
});

test('an existing .env file whose write fails is put back as it was', async () => {
    await writeFile(join(projectFolder, '.env'), 'A=1\nB=two\n');
    await failWritesAfterOneCut(0);

    const failure = await saveToCheckedEnvFile(join(projectFolder, '.env'), 'K', 'sk_live_51Hx', guard).catch(
        (error: unknown) => error,
    );

    expect(failure).not.toBeInstanceOf(EnvFileIncompleteError);
    expect(await readFile(join(projectFolder, '.env'), 'utf8')).toBe('A=1\nB=two\n');
});

test('an existing .env file whose write fails and cannot be put back says it may be incomplete', async () => {
    await writeFile(join(projectFolder, '.env'), 'A=1\nB=two\n');
    await failWritesAfterOneCut(1);

    const failure = await saveToCheckedEnvFile(join(projectFolder, '.env'), 'K', 'sk_live_51Hx', guard).catch(
        (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvFileIncompleteError);
});

test('a new .env file whose write fails is not left behind', async () => {
    await failWritesAfterOneCut(0);

    await expect(saveToCheckedEnvFile(join(projectFolder, 'new.env'), 'K', 'sk_live_51Hx', guard)).rejects.toThrow();

    expect(await readdir(projectFolder)).toEqual(['.probe']);
});
