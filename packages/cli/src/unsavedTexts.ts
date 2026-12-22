import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const UNSAVED_TEXT_PREFIX = 'unsaved-secret-';
export const OLD_ENV_FILE_PREFIX = 'old-env-file-';

const writePrivateFile = async (directory: string, prefix: string, text: string): Promise<string> => {
    const path = join(directory, `${prefix}${Date.now()}-${randomUUID().slice(0, 8)}.txt`);

    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(path, text, { mode: 0o600, flag: 'wx' });

    return path;
};

export const createUnsavedTexts = (directory: string) => ({
    keep: (text: string): Promise<string> => writePrivateFile(directory, UNSAVED_TEXT_PREFIX, text),

    keepOldEnvFile: (contents: string): Promise<string> => writePrivateFile(directory, OLD_ENV_FILE_PREFIX, contents),

    deleteKeptFile: (path: string): Promise<void> => rm(path, { force: true }),
});

export type UnsavedTexts = ReturnType<typeof createUnsavedTexts>;
