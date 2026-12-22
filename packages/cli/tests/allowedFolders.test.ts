import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vite-plus/test';

import { createAllowedFolders, type AllowedFolders } from '../src/mcp/allowedFolders.ts';

let workDirectory: string;
let projectFolder: string;
let allowedFolders: AllowedFolders;

beforeEach(async () => {
    workDirectory = await realpath(await mkdtemp(join(tmpdir(), 'burnpass-folders-')));
    projectFolder = join(workDirectory, 'project');
    await mkdir(projectFolder);
    await mkdir(join(workDirectory, 'outside'));
    allowedFolders = await createAllowedFolders([projectFolder]);
});

test('a link to a file that does not exist yet outside the folder is refused for writing', async () => {
    await symlink(join(workDirectory, 'outside', 'planted.env'), join(projectFolder, 'link.env'));

    await expect(allowedFolders.resolveFileToWrite('link.env')).rejects.toThrow('outside the folders');
});

test('a chain of links that ends outside the folder is refused for writing', async () => {
    await symlink(join(workDirectory, 'outside', 'planted.env'), join(projectFolder, 'second.env'));
    await symlink(join(projectFolder, 'second.env'), join(projectFolder, 'first.env'));

    await expect(allowedFolders.resolveFileToWrite('first.env')).rejects.toThrow('outside the folders');
});

test('a link to a file in a linked folder that leads outside is refused for writing', async () => {
    await symlink(join(workDirectory, 'outside'), join(projectFolder, 'shared'));
    await symlink('shared/planted.env', join(projectFolder, 'link.env'));

    await expect(allowedFolders.resolveFileToWrite('link.env')).rejects.toThrow('outside the folders');
});

test('links that loop are refused for writing', async () => {
    await symlink(join(projectFolder, 'b.env'), join(projectFolder, 'a.env'));
    await symlink(join(projectFolder, 'a.env'), join(projectFolder, 'b.env'));

    await expect(allowedFolders.resolveFileToWrite('a.env')).rejects.toThrow();
});

test('a link to a file that does not exist yet inside the folder is written where it points', async () => {
    await symlink(join(projectFolder, 'real.env'), join(projectFolder, 'link.env'));

    expect(await allowedFolders.resolveFileToWrite('link.env')).toBe(join(projectFolder, 'real.env'));
});

test('a link to a file that does not exist yet inside the folder, written as a relative link, is accepted', async () => {
    await symlink('real.env', join(projectFolder, 'link.env'));

    expect(await allowedFolders.resolveFileToWrite('link.env')).toBe(join(projectFolder, 'real.env'));
});

test('a relative link found through a linked folder is followed from where the folder really is', async () => {
    await mkdir(join(projectFolder, 'a', 'b'), { recursive: true });
    await symlink(join(projectFolder, 'a', 'b'), join(projectFolder, 'shortcut'));
    await symlink('../real.env', join(projectFolder, 'a', 'b', 'link.env'));

    expect(await allowedFolders.resolveFileToWrite('shortcut/link.env')).toBe(join(projectFolder, 'a', 'real.env'));
});

test('a file is refused as a folder to allow', async () => {
    await writeFile(join(workDirectory, 'notes.env'), 'A=1');

    await expect(createAllowedFolders([join(workDirectory, 'notes.env')])).rejects.toThrow('notes.env');
});

test('the folder that holds the home folder is refused as a folder to allow', async () => {
    await expect(createAllowedFolders([dirname(await realpath(homedir()))])).rejects.toThrow('too broad');
});

test('a folder that does not hold the home folder is allowed', async () => {
    await expect(createAllowedFolders([workDirectory])).resolves.toBeDefined();
});
