import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, parse, relative, resolve } from 'node:path';

import { CommandError } from '../commandError.ts';
import {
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

            return ensureIsInsideAllowedFolders(path, realPath);
        },
        resolveFileToWrite: async (path) => {
            refuseEmptyPath(path);
            const absolutePath = resolve(projectFolder, path);
            const realPath =
                (await realpath(absolutePath).catch(() => null)) ??
                resolve(await resolveExistingFolder(dirname(absolutePath), path), basename(absolutePath));

            return ensureIsInsideAllowedFolders(path, realPath);
        },
    };
};

const refuseEmptyPath = (path: string): void => {
    if (path.trim() === '') {
        throw new CommandError(EMPTY_PATH_MESSAGE);
    }
};

const isTooBroadToAllow = async (realFolder: string): Promise<boolean> => {
    return realFolder === parse(realFolder).root || realFolder === (await realpath(homedir()));
};

const resolveAllowedFolder = async (folder: string): Promise<string> => {
    const realFolder = await realpath(folder).catch(() => {
        throw new CommandError(describeMissingFolder(folder));
    });

    if (await isTooBroadToAllow(realFolder)) {
        throw new CommandError(describeTooBroadFolder(realFolder));
    }

    return realFolder;
};

const resolveExistingFolder = async (folder: string, requestedPath: string): Promise<string> => {
    return realpath(folder).catch(() => {
        throw new CommandError(describeMissingFolderForPath(requestedPath));
    });
};

const isInsideFolder = (path: string, folder: string): boolean => {
    const pathFromFolder = relative(folder, path);

    return pathFromFolder !== '' && !pathFromFolder.startsWith('..') && !isAbsolute(pathFromFolder);
};
