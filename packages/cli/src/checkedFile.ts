import { constants, open, realpath, rm, stat, type FileHandle } from 'node:fs/promises';

import { buildEnvFileContents, EnvFileIncompleteError } from './envFile.ts';

export type PathGuard = (realPath: string) => void;

class FileMovedWhileOpeningError extends Error {
    constructor() {
        super('The file changed while it was being opened.');
    }
}

const DO_NOT_FOLLOW_FINAL_LINK = constants.O_NOFOLLOW;

const isSameFile = (first: { ino: number; dev: number }, second: { ino: number; dev: number }): boolean => {
    return first.ino === second.ino && first.dev === second.dev;
};

const confirmHandleIsInsideAllowedFolders = async (
    handle: FileHandle,
    path: string,
    guard: PathGuard,
): Promise<void> => {
    const realPath = await realpath(path);

    guard(realPath);

    if (!isSameFile(await handle.stat(), await stat(realPath))) {
        throw new FileMovedWhileOpeningError();
    }
};

const removeEmptyFileCreatedHere = async (handle: FileHandle, path: string): Promise<void> => {
    const realPath = await realpath(path).catch(() => null);

    if (realPath === null) {
        return;
    }

    const found = await stat(realPath).catch(() => null);
    const created = await handle.stat();
    const isEmptyFileCreatedHere = found !== null && isSameFile(created, found) && created.size === 0;

    if (isEmptyFileCreatedHere) {
        await rm(realPath, { force: true });
    }
};

const confirmOrRemoveCreatedFile = async (
    handle: FileHandle,
    path: string,
    guard: PathGuard,
    wasCreatedHere: boolean,
): Promise<void> => {
    await confirmHandleIsInsideAllowedFolders(handle, path, guard).catch(async (error: unknown) => {
        if (wasCreatedHere) {
            await removeEmptyFileCreatedHere(handle, path).catch(() => undefined);
        }

        throw error;
    });
};

const overwrite = async (handle: FileHandle, text: string): Promise<void> => {
    const bytes = Buffer.from(text, 'utf8');
    let written = 0;

    await handle.truncate(0);
    while (written < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, written, bytes.length - written, written);
        written += bytesWritten;
    }
};

export const readCheckedFile = async (path: string, guard: PathGuard): Promise<string> => {
    const handle = await open(path, constants.O_RDONLY | DO_NOT_FOLLOW_FINAL_LINK);

    try {
        await confirmHandleIsInsideAllowedFolders(handle, path, guard);

        return await handle.readFile('utf8');
    } finally {
        await handle.close();
    }
};

export const saveToCheckedFile = async (path: string, revealedText: string, guard: PathGuard): Promise<void> => {
    const handle = await open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | DO_NOT_FOLLOW_FINAL_LINK,
        0o600,
    );

    try {
        await confirmOrRemoveCreatedFile(handle, path, guard, true);
        await overwrite(handle, revealedText).catch(async (error: unknown) => {
            await removeEmptyOrPartialFile(handle, path);
            throw error;
        });
    } finally {
        await handle.close();
    }
};

const openEnvFile = async (path: string): Promise<{ handle: FileHandle; wasCreatedHere: boolean }> => {
    const existing = await open(path, constants.O_RDWR | DO_NOT_FOLLOW_FINAL_LINK).catch(
        (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') {
                return null;
            }

            throw error;
        },
    );

    if (existing !== null) {
        return { handle: existing, wasCreatedHere: false };
    }

    const created = await open(
        path,
        constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | DO_NOT_FOLLOW_FINAL_LINK,
        0o600,
    );

    return { handle: created, wasCreatedHere: true };
};

const buildContentsOrRemoveNewFile = async (
    buildContents: () => string,
    handle: FileHandle,
    path: string,
    wasCreatedHere: boolean,
): Promise<string> => {
    try {
        return buildContents();
    } catch (error) {
        if (wasCreatedHere) {
            await removeEmptyOrPartialFile(handle, path);
        }

        throw error;
    }
};

export const saveToCheckedEnvFile = async (
    path: string,
    key: string,
    revealedText: string,
    guard: PathGuard,
): Promise<void> => {
    const { handle, wasCreatedHere } = await openEnvFile(path);

    try {
        await confirmOrRemoveCreatedFile(handle, path, guard, wasCreatedHere);

        const existingContents = wasCreatedHere ? null : await handle.readFile('utf8');

        const updatedContents = await buildContentsOrRemoveNewFile(
            () => buildEnvFileContents(existingContents ?? '', key, revealedText),
            handle,
            path,
            wasCreatedHere,
        );

        await overwrite(handle, updatedContents).catch(async (error: unknown) => {
            if (existingContents === null) {
                await removeEmptyOrPartialFile(handle, path);
                throw error;
            }

            const wasPutBack = await overwrite(handle, existingContents).then(
                () => true,
                () => false,
            );
            const isUnchanged = wasPutBack || (await readWhole(handle).catch(() => null)) === existingContents;

            throw isUnchanged ? error : new EnvFileIncompleteError(path);
        });
    } finally {
        await handle.close();
    }
};

const readWhole = async (handle: FileHandle): Promise<string> => {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(size);

    await handle.read(buffer, 0, size, 0);

    return buffer.toString('utf8');
};

const removeEmptyOrPartialFile = async (handle: FileHandle, path: string): Promise<void> => {
    await handle.truncate(0).catch(() => undefined);
    await removeEmptyFileCreatedHere(handle, path).catch(() => undefined);
};
