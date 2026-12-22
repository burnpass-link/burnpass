import { randomUUID } from 'node:crypto';
import {
    access,
    chmod,
    constants,
    mkdir,
    open,
    readFile,
    realpath,
    rename,
    rm,
    stat,
    writeFile,
} from 'node:fs/promises';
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
const LOCK_WAIT_LIMIT_MS = 30_000;
const MAX_SAVE_ATTEMPTS = 5;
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

const isStale = (found: { mtimeMs: number }, staleLockMs: number): boolean => {
    return Math.abs(Date.now() - found.mtimeMs) > staleLockMs;
};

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

    const throwBusy = (): never => {
        throw new SavedLinksFileError(
            `Can't write to ${path} because another BurnPass command is using it. Try again.`,
        );
    };

    const clearLockIfStale = async (lockedPath: string): Promise<void> => {
        const found = await stat(lockedPath).catch(() => null);

        if (found === null) {
            return;
        }
        if (!isStale(found, staleLockMs)) {
            return;
        }

        const claimPath = `${lockedPath}.claim-${found.ino}-${Math.floor(found.mtimeMs)}`;
        const wasClaimed = await mkdir(claimPath).then(
            () => true,
            () => false,
        );

        if (!wasClaimed) {
            await clearLockIfStale(claimPath);
            return;
        }

        const stillFound = await stat(lockedPath).catch(() => null);
        const isSameLock = stillFound?.ino === found.ino && stillFound.mtimeMs === found.mtimeMs;

        try {
            if (isSameLock) {
                await rm(lockedPath, { recursive: true, force: true }).catch(throwWriteFailure);
            }
        } finally {
            await rm(claimPath, { recursive: true, force: true }).catch(() => undefined);
        }
    };

    const createLockFile = async (ownerId: string): Promise<boolean> => {
        const lockFile = await open(lockPath, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
            return error.code === 'EEXIST' ? null : throwWriteFailure(error);
        });

        if (lockFile === null) {
            return false;
        }

        await lockFile.writeFile(ownerId).catch(async (error: NodeJS.ErrnoException) => {
            await lockFile.close().catch(() => undefined);
            await rm(lockPath, { force: true }).catch(() => undefined);

            return throwWriteFailure(error);
        });
        await lockFile.close();

        return true;
    };

    const acquireLock = async (ownerId: string): Promise<void> => {
        const giveUpAt = Date.now() + lockWaitLimitMs;

        while (Date.now() < giveUpAt) {
            if (await createLockFile(ownerId)) {
                return;
            }

            await clearLockIfStale(lockPath);
            await wait(LOCK_RETRY_MS + Math.random() * LOCK_RETRY_MS);
        }

        throwBusy();
    };

    const isLockHeldBy = async (ownerId: string): Promise<boolean> => {
        return (await readFile(lockPath, 'utf8').catch(() => null)) === ownerId;
    };

    const releaseLock = async (ownerId: string): Promise<void> => {
        if (await isLockHeldBy(ownerId)) {
            await rm(lockPath, { force: true }).catch(() => undefined);
        }
    };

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

        if (!(await isLockHeldBy(ownerId))) {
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
            await acquireLock(ownerId);

            const wasWritten = await writeChange(change, ownerId).finally(() => releaseLock(ownerId));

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
