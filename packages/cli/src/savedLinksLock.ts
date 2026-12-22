import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const LOCK_RETRY_MS = 20;

interface FileLockOptions {
    lockPath: string;
    staleLockMs: number;
    lockWaitLimitMs: number;
    throwBusy: () => never;
    throwWriteFailure: (error: NodeJS.ErrnoException) => never;
}

const isStale = (found: { mtimeMs: number }, staleLockMs: number): boolean => {
    return Math.abs(Date.now() - found.mtimeMs) > staleLockMs;
};

export const createFileLock = ({
    lockPath,
    staleLockMs,
    lockWaitLimitMs,
    throwBusy,
    throwWriteFailure,
}: FileLockOptions) => {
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

    const isHeldBy = async (ownerId: string): Promise<boolean> => {
        return (await readFile(lockPath, 'utf8').catch(() => null)) === ownerId;
    };

    return {
        isHeldBy,

        acquire: async (ownerId: string): Promise<void> => {
            const giveUpAt = Date.now() + lockWaitLimitMs;

            while (Date.now() < giveUpAt) {
                if (await createLockFile(ownerId)) {
                    return;
                }

                await clearLockIfStale(lockPath);
                await wait(LOCK_RETRY_MS + Math.random() * LOCK_RETRY_MS);
            }

            throwBusy();
        },

        release: async (ownerId: string): Promise<void> => {
            if (await isHeldBy(ownerId)) {
                await rm(lockPath, { force: true }).catch(() => undefined);
            }
        },
    };
};
