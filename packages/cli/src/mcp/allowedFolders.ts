import { lstat, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, parse, relative, resolve } from 'node:path';

import type { PathGuard } from '../checkedFile.ts';
import { CommandError } from '../commandError.ts';
import {
    describeFileInsteadOfFolder,
    describeFileNotFound,
    describeMissingFolder,
    describeMissingFolderForPath,
    describeOutsideAllowedFolders,
    describeTooBroadFolder,
    describeUnreadableFile,
    EMPTY_PATH_MESSAGE,
} from '../inputMessages.ts';

export interface AllowedFolders {
    folders: string[];
    resolveFileToRead: (path: string) => Promise<string>;
    resolveFileToWrite: (path: string) => Promise<string>;
    guardFor: (requestedPath: string) => PathGuard;
}

export const createAllowedFolders = async (requestedFolders: string[]): Promise<AllowedFolders> => {
    const folders = await Promise.all(requestedFolders.map(resolveAllowedFolder));
    const [projectFolder] = folders;

    const ensureIsInsideAllowedFolders = (requestedPath: string, realPath: string): string => {
        if (!folders.some((folder) => isInsideFolder(realPath, folder))) {
            throw new CommandError(describeOutsideAllowedFolders(requestedPath, folders));
        }

        return realPath;
    };

    return {
        folders,
        resolveFileToRead: async (path) => {
            refuseEmptyPath(path);
            const realPath = await realpath(resolve(projectFolder, path)).catch((error: NodeJS.ErrnoException) => {
                throw new CommandError(
                    error.code === 'ENOENT' ? describeFileNotFound(path) : describeUnreadableFile(path),
                );
            });

            if (folders.includes(realPath)) {
                throw new CommandError(describeUnreadableFile(path));
            }

            return ensureIsInsideAllowedFolders(path, realPath);
        },
        resolveFileToWrite: async (path) => {
            refuseEmptyPath(path);
            const landingPath = await findWhereWriteLands(resolve(projectFolder, path), path);

            return folders.includes(landingPath) ? landingPath : ensureIsInsideAllowedFolders(path, landingPath);
        },
        guardFor: (requestedPath) => (realPath) => {
            ensureIsInsideAllowedFolders(requestedPath, realPath);
        },
    };
};

const refuseEmptyPath = (path: string): void => {
    if (path.trim() === '') {
        throw new CommandError(EMPTY_PATH_MESSAGE);
    }
};

const isTooBroadToAllow = async (realFolder: string): Promise<boolean> => {
    const realHome = await realpath(homedir());
    const isRoot = realFolder === parse(realFolder).root;

    return isRoot || realFolder === realHome || isInsideFolder(realHome, realFolder);
};

const resolveAllowedFolder = async (folder: string): Promise<string> => {
    const realFolder = await realpath(folder).catch(() => {
        throw new CommandError(describeMissingFolder(folder));
    });

    if (!(await stat(realFolder)).isDirectory()) {
        throw new CommandError(describeFileInsteadOfFolder(folder));
    }
    if (await isTooBroadToAllow(realFolder)) {
        throw new CommandError(describeTooBroadFolder(realFolder));
    }

    return realFolder;
};

const MAX_LINKS_TO_FOLLOW = 40;

const findWhereWriteLands = async (path: string, requestedPath: string): Promise<string> => {
    let current = path;

    for (let followed = 0; followed <= MAX_LINKS_TO_FOLLOW; followed++) {
        const realFolder = await realpath(dirname(current)).catch(() => {
            throw new CommandError(describeMissingFolderForPath(requestedPath));
        });
        const candidate = resolve(realFolder, basename(current));
        const found = await lstat(candidate).catch(() => null);

        if (!found?.isSymbolicLink()) {
            return candidate;
        }

        current = resolve(realFolder, await readlink(candidate));
    }

    throw new CommandError(describeUnreadableFile(requestedPath));
};

const isInsideFolder = (path: string, folder: string): boolean => {
    const pathFromFolder = relative(folder, path);

    return pathFromFolder !== '' && !pathFromFolder.startsWith('..') && !isAbsolute(pathFromFolder);
};
