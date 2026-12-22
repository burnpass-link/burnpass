import { randomUUID } from 'node:crypto';
import { access, chmod, constants, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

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
const LOCK_RETRY_MS = 20;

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

const isLockStale = (lockPath: string): Promise<boolean> =>
    stat(lockPath).then(
        (found) => Date.now() - found.mtimeMs > STALE_LOCK_MS,
        () => false,
    );

const withoutExpired = <Saved extends { expiresAt: string }>(
    savedById: Record<string, Saved>,
): Record<string, Saved> => {
    const now = Date.now();

    return Object.fromEntries(Object.entries(savedById).filter(([, saved]) => Date.parse(saved.expiresAt) > now));
};

export const createSavedLinks = (path: string) => {
    const lockPath = `${path}.lock`;

    const throwDamaged = (): never => {
        throw new SavedLinksFileError(`The file ${path} is damaged, so BurnPass can't read your saved links.`);
    };

    const throwUnreadable = (): never => {
        throw new SavedLinksFileError(
            `Can't read ${path}. Check the permissions of the file and its folder, then try again.`,
        );
    };

    const throwUnwritable = (): never => {
        throw new SavedLinksFileError(
            `Can't write to ${path}. Check the permissions of the file and its folder, then try again.`,
        );
    };

    const throwDiskFull = (): never => {
        throw new SavedLinksFileError(`Can't write to ${path} because the disk is full.`);
    };

    const throwWriteFailure = (error: NodeJS.ErrnoException): never => {
        return error.code === 'ENOSPC' ? throwDiskFull() : throwUnwritable();
    };

    const throwReadFailure = (error: NodeJS.ErrnoException): never => {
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

        await mkdir(folder, { recursive: true, mode: 0o700 }).catch(throwUnwritable);
        await access(folder, constants.W_OK | constants.X_OK).catch(throwUnwritable);

        if (await doesPathExist(path)) {
            await access(path, constants.W_OK).catch(throwUnwritable);
        }
    };

    const acquireLock = async (): Promise<void> => {
        for (;;) {
            const wasAcquired = await mkdir(lockPath, { mode: 0o700 }).then(
                () => true,
                (error: NodeJS.ErrnoException) => (error.code === 'EEXIST' ? false : throwUnwritable()),
            );

            if (wasAcquired) {
                return;
            }
            if (await isLockStale(lockPath)) {
                await rm(lockPath, { recursive: true, force: true });
            } else {
                await wait(LOCK_RETRY_MS + Math.random() * LOCK_RETRY_MS);
            }
        }
    };

    const changeSavedLinks = async (change: (savedLinks: SavedLinksFile) => SavedLinksFile): Promise<void> => {
        await ensureFileCanBeWritten();
        await acquireLock();

        try {
            const { secrets, secretRequests } = change(await readSavedLinks());
            const unexpired = { secrets: withoutExpired(secrets), secretRequests: withoutExpired(secretRequests) };
            const targetPath = await realpath(path).catch(() => path);
            const temporaryPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`;
            const deleteTemporaryFile = (error: NodeJS.ErrnoException) =>
                rm(temporaryPath, { force: true })
                    .catch(() => undefined)
                    .then(() => throwWriteFailure(error));

            await writeFile(temporaryPath, JSON.stringify(unexpired, null, 4), { mode: 0o600 }).catch(
                deleteTemporaryFile,
            );
            await rename(temporaryPath, targetPath).catch(deleteTemporaryFile);
            await chmod(targetPath, 0o600).catch(throwWriteFailure);
        } finally {
            await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
        }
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
