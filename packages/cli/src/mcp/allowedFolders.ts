import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, parse, relative, resolve } from 'node:path';

import { CommandError } from '../cli.ts';
import { EMPTY_PATH_MESSAGE, OUTSIDE_ALLOWED_FOLDERS_MESSAGE } from '../inputMessages.ts';
import { describeUnreadableFile } from '../secretInput.ts';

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
            throw new CommandError(OUTSIDE_ALLOWED_FOLDERS_MESSAGE(requestedPath, folders));
        }

        return realPath;
    };

    return {
        folders,
        resolveFileToRead: async (path) => {
            refuseEmptyPath(path);
            const realPath = await realpath(resolve(projectFolder, path)).catch(() => {
                throw new CommandError(describeUnreadableFile(path));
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
        throw new CommandError(`The folder ${folder} doesn't exist. Use --folder with a folder that does.`);
    });

    if (await isTooBroadToAllow(realFolder)) {
        throw new CommandError(
            `${realFolder} is too broad: BurnPass could read every file under it, SSH keys included. Start the server with --folder set to a project folder.`,
        );
    }

    return realFolder;
};

const resolveExistingFolder = async (folder: string, requestedPath: string): Promise<string> => {
    return realpath(folder).catch(() => {
        throw new CommandError(`The folder for ${requestedPath} doesn't exist. Create or choose a different path.`);
    });
};

const isInsideFolder = (path: string, folder: string): boolean => {
    const pathFromFolder = relative(folder, path);

    return pathFromFolder !== '' && !pathFromFolder.startsWith('..') && !isAbsolute(pathFromFolder);
};
