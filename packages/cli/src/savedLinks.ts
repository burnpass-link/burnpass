import { randomUUID } from 'node:crypto';
import { access, chmod, constants, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { describeUnreadableFile } from './inputMessages.ts';
import { createFileLock } from './savedLinksLock.ts';
import {
    describeBusySavedLinks,
    describeDamagedSavedLinks,
    describeDiskFullForSavedLinks,
    describeUnreadableSavedLinks,
    describeUnwritableSavedLinks,
} from './savedLinksMessages.ts';

export interface SavedSecret {
    origin: string;
    manageToken: string;
    expiresAt: string;
}

export interface SavedSecretRequest {
    origin: string;
    replyLink: string;
    expiresAt: string;
}

interface SavedLinksFile {
    secrets: Record<string, SavedSecret>;
    secretRequests: Record<string, SavedSecretRequest>;
}

export class SavedLinksFileError extends Error {}

const EMPTY_SAVED_LINKS: SavedLinksFile = { secrets: {}, secretRequests: {} };
const STALE_LOCK_MS = 10_000;
const LOCK_WAIT_LIMIT_MS = 30_000;
const MAX_SAVE_ATTEMPTS = 5;

export const burnPassConfigFolder = (env: NodeJS.ProcessEnv): string => {
    const configDirectory = env.XDG_CONFIG_HOME || join(homedir(), '.config');

    return join(configDirectory, 'burnpass');
};

export const savedLinksPath = (env: NodeJS.ProcessEnv): string => {
    return join(burnPassConfigFolder(env), 'links.json');
};

export const forgetSavedLinkIfPossible = (forget: () => Promise<void>): Promise<void> => {
    return forget().catch(() => undefined);
};

const isRecord = (candidate: unknown): candidate is Record<string, unknown> => {
    return typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate);
};

const isSavedLinksFile = (candidate: unknown): candidate is SavedLinksFile => {
    return isRecord(candidate) && isRecord(candidate.secrets) && isRecord(candidate.secretRequests);
};

const isMissingPathError = (error: NodeJS.ErrnoException): boolean => {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR';
};

const isPermissionError = (error: NodeJS.ErrnoException): boolean => {
    return error.code === 'EACCES' || error.code === 'EPERM';
};

const doesPathExist = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );

const withoutExpired = <Saved extends { expiresAt: string }>(
    savedById: Record<string, Saved>,
): Record<string, Saved> => {
    const now = Date.now();

    return Object.fromEntries(Object.entries(savedById).filter(([, saved]) => Date.parse(saved.expiresAt) > now));
};

export const createSavedLinks = (
    path: string,
    { staleLockMs = STALE_LOCK_MS, lockWaitLimitMs = LOCK_WAIT_LIMIT_MS } = {},
) => {
    const lockPath = `${path}.lock`;

    const throwDamaged = (): never => {
        throw new SavedLinksFileError(describeDamagedSavedLinks(path));
    };

    const throwUnreadable = (): never => {
        throw new SavedLinksFileError(describeUnreadableSavedLinks(path));
    };

    const throwUnwritable = (): never => {
        throw new SavedLinksFileError(describeUnwritableSavedLinks(path));
    };

    const throwDiskFull = (): never => {
        throw new SavedLinksFileError(describeDiskFullForSavedLinks(path));
    };

    const throwBusy = (): never => {
        throw new SavedLinksFileError(describeBusySavedLinks(path));
    };

    const throwWriteFailure = (error: NodeJS.ErrnoException): never => {
        return error.code === 'ENOSPC' ? throwDiskFull() : throwUnwritable();
    };

    const throwNotAFile = (): never => {
        throw new SavedLinksFileError(describeUnreadableFile(path));
    };

    const throwReadFailure = (error: NodeJS.ErrnoException): never => {
        if (error.code === 'EISDIR') {
            return throwNotAFile();
        }

        return isPermissionError(error) ? throwUnreadable() : throwDamaged();
    };

    const readSavedLinks = async (): Promise<SavedLinksFile> => {
        const contents = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
            return isMissingPathError(error) ? null : throwReadFailure(error);
        });

        if (contents === null) {
            return EMPTY_SAVED_LINKS;
        }

        const savedLinks: unknown = (() => {
            try {
                return JSON.parse(contents);
            } catch {
                return null;
            }
        })();

        return isSavedLinksFile(savedLinks) ? savedLinks : throwDamaged();
    };

    const ensureFileCanBeWritten = async (): Promise<void> => {
        const folder = dirname(path);

        await mkdir(folder, { recursive: true, mode: 0o700 }).catch(throwWriteFailure);
        await access(folder, constants.W_OK | constants.X_OK).catch(throwUnwritable);

        if (await doesPathExist(path)) {
            await access(path, constants.W_OK).catch(throwUnwritable);
        }
    };

    const lock = createFileLock({ lockPath, staleLockMs, lockWaitLimitMs, throwBusy, throwWriteFailure });

    const writeChange = async (
        change: (savedLinks: SavedLinksFile) => SavedLinksFile,
        ownerId: string,
    ): Promise<boolean> => {
        const { secrets, secretRequests } = change(await readSavedLinks());
        const unexpired = { secrets: withoutExpired(secrets), secretRequests: withoutExpired(secretRequests) };
        const targetPath = await realpath(path).catch(() => path);
        const temporaryPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`;
        const deleteTemporaryFile = (error: NodeJS.ErrnoException) =>
            rm(temporaryPath, { force: true })
                .catch(() => undefined)
                .then(() => throwWriteFailure(error));

        await writeFile(temporaryPath, JSON.stringify(unexpired, null, 4), { mode: 0o600 }).catch(deleteTemporaryFile);

        if (!(await lock.isHeldBy(ownerId))) {
            await rm(temporaryPath, { force: true });
            return false;
        }

        await rename(temporaryPath, targetPath).catch(deleteTemporaryFile);
        await chmod(targetPath, 0o600).catch(throwWriteFailure);

        return true;
    };

    const changeSavedLinks = async (change: (savedLinks: SavedLinksFile) => SavedLinksFile): Promise<void> => {
        await ensureFileCanBeWritten();

        for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt++) {
            const ownerId = randomUUID();
            await lock.acquire(ownerId);

            const wasWritten = await writeChange(change, ownerId).finally(() => lock.release(ownerId));

            if (wasWritten) {
                return;
            }
        }

        throwBusy();
    };

    const savedLinksOfKind = <Kind extends keyof SavedLinksFile>(kind: Kind) => {
        type Saved = SavedLinksFile[Kind][string];

        return {
            save: (id: string, saved: Saved): Promise<void> => {
                return changeSavedLinks((savedLinks) => ({
                    ...savedLinks,
                    [kind]: { ...savedLinks[kind], [id]: saved },
                }));
            },

            find: async (id: string): Promise<Saved | null> => {
                return ((await readSavedLinks())[kind][id] as Saved | undefined) ?? null;
            },

            forget: (id: string): Promise<void> => {
                return changeSavedLinks((savedLinks) => {
                    const { [id]: _forgotten, ...remaining } = savedLinks[kind];

                    return { ...savedLinks, [kind]: remaining };
                });
            },
        };
    };

    return {
        ensureCanBeUsed: async (): Promise<void> => {
            await readSavedLinks();
            await ensureFileCanBeWritten();
        },
        secrets: savedLinksOfKind('secrets'),
        secretRequests: savedLinksOfKind('secretRequests'),
    };
};

export type SavedLinks = ReturnType<typeof createSavedLinks>;
