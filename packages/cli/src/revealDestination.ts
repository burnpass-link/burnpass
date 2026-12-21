import { randomUUID } from 'node:crypto';
import { access, constants, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseEnv } from 'node:util';

import { CommandError, type Cli } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import type { Terminal } from './terminal.ts';
import type { UnsavedTexts } from './unsavedTexts.ts';

export type FileDestination = { kind: 'file'; path: string } | { kind: 'envFile'; path: string; key: string };

export type RevealDestination = { kind: 'clipboard' } | { kind: 'terminal' } | FileDestination;

const PLAIN_ENV_VALUE_PATTERN = /^[A-Za-z0-9_\-.:/@+=,]*$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const readFileDestination = (path: string, key: string | undefined): FileDestination => {
    if (key === undefined) return { kind: 'file', path };
    if (!ENV_KEY_PATTERN.test(key)) throw new CommandError(`${key} can't be used as a .env key.`);

    return { kind: 'envFile', path, key };
};

export const ensureDestinationIsReady = async (destination: RevealDestination, terminal: Terminal): Promise<void> => {
    if (destination.kind === 'clipboard' && !(await terminal.clipboard.isAvailable())) {
        throw new CommandError("There's no clipboard here to copy it to. Pass --save-to PATH, or --print to print it.");
    }
    if (destination.kind === 'file' || destination.kind === 'envFile') await ensureFileDestinationIsReady(destination);
};

export const ensureFileDestinationIsReady = async (destination: FileDestination): Promise<void> => {
    await ensureFolderCanBeWritten(dirname(destination.path));

    switch (destination.kind) {
        case 'file':
            return ensureNewFileCanBeCreated(destination.path);
        case 'envFile':
            return ensureEnvFileCanBeUpdated(destination.path);
    }
};

export const saveRevealedText = async (
    revealedText: string,
    destination: RevealDestination,
    { terminal, unsavedTexts }: Pick<Cli, 'terminal' | 'unsavedTexts'>,
): Promise<void> => {
    switch (destination.kind) {
        case 'clipboard':
            await keepTextWhenSavingFails(
                revealedText,
                () => terminal.clipboard.copyUntilCleared(revealedText),
                (keptPath) => `Couldn't copy the secret to your clipboard, so it's saved in ${keptPath} instead.`,
                unsavedTexts,
            );
            terminal.writeNotice(`Copied it to your clipboard. It clears in ${CLIPBOARD_CLEAR_DELAY_SECONDS} seconds.`);
            return;
        case 'terminal':
            terminal.writeOutput(revealedText);
            return;
        case 'file':
        case 'envFile':
            await saveToFileDestination(revealedText, destination, unsavedTexts);
            terminal.writeNotice(describeSavedFile(destination));
            return;
    }
};

export const saveToFileDestination = async (
    revealedText: string,
    destination: FileDestination,
    unsavedTexts: UnsavedTexts,
): Promise<void> => {
    await keepTextWhenSavingFails(
        revealedText,
        () => writeToFileDestination(revealedText, destination),
        (keptPath) => `Couldn't save the secret to ${destination.path}, so it's saved in ${keptPath} instead.`,
        unsavedTexts,
    );
};

export const describeSavedFile = (destination: FileDestination): string => {
    switch (destination.kind) {
        case 'file':
            return `Saved it to ${destination.path}.`;
        case 'envFile':
            return `Saved it to ${destination.path} as ${destination.key}.`;
    }
};

const writeToFileDestination = async (revealedText: string, destination: FileDestination): Promise<void> => {
    switch (destination.kind) {
        case 'file':
            return saveToFile(destination.path, revealedText);
        case 'envFile':
            return saveToEnvFile(destination.path, destination.key, revealedText);
    }
};

const keepTextWhenSavingFails = async (
    revealedText: string,
    save: () => Promise<void>,
    describeKept: (keptPath: string) => string,
    unsavedTexts: UnsavedTexts,
): Promise<void> => {
    const wasSaved = await save().then(
        () => true,
        () => false,
    );

    if (wasSaved) {
        return;
    }

    const keptPath = await unsavedTexts.keep(revealedText).catch(() => {
        throw new CommandError(
            "Couldn't save the secret anywhere, and it can't be opened again. Ask the sender for a new link.",
        );
    });

    throw new CommandError(describeKept(keptPath));
};

const isFolder = (path: string): Promise<boolean> =>
    stat(path).then(
        (found) => found.isDirectory(),
        () => false,
    );

const doesPathExist = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );

const ensureFolderCanBeWritten = async (folder: string): Promise<void> => {
    if (!(await isFolder(folder))) {
        throw new CommandError(
            `The folder ${folder} doesn't exist, so nothing was opened. Check the path and try again.`,
        );
    }

    await access(folder, constants.W_OK | constants.X_OK).catch(() => {
        throw new CommandError(
            `Can't write to the folder ${folder}, so nothing was opened. Check the folder's permissions and try again.`,
        );
    });
};

const ensureNewFileCanBeCreated = async (path: string): Promise<void> => {
    if (await doesPathExist(path)) {
        throw new CommandError(describeExistingFile(path));
    }
};

const ensureEnvFileCanBeUpdated = async (path: string): Promise<void> => {
    if (await isFolder(path)) {
        throw new CommandError(`${path} is a folder, not a file, so nothing was opened. Pick a .env file path.`);
    }
    if (!(await doesPathExist(path))) {
        return;
    }

    await access(path, constants.R_OK | constants.W_OK).catch(() => {
        throw new CommandError(
            `Can't read and write ${path}, so nothing was opened. Check its permissions and try again.`,
        );
    });
};

const readEnvFileContents = (path: string): Promise<string> =>
    readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
            return '';
        }

        throw error;
    });

const saveToFile = async (path: string, revealedText: string): Promise<void> => {
    await writeFile(path, revealedText, { mode: 0o600, flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'EEXIST' ? new CommandError(describeExistingFile(path)) : error;
    });
};

const saveToEnvFile = async (path: string, key: string, revealedText: string): Promise<void> => {
    const envFileContents = await readEnvFileContents(path);
    const lines = envFileContents === '' ? [] : envFileContents.replace(/\n$/, '').split('\n');
    const assignment = formatEnvAssignment(key, revealedText);
    const keyAssignmentPattern = new RegExp(`^\\s*(export\\s+)?${escapeRegExp(key)}\\s*=`);
    const hasKey = lines.some((line) => keyAssignmentPattern.test(line));
    const updatedLines = hasKey
        ? lines.map((line) => (keyAssignmentPattern.test(line) ? assignment : line))
        : [...lines, assignment];

    await replaceFileContents(path, `${updatedLines.join('\n')}\n`);
};

const replaceFileContents = async (path: string, contents: string): Promise<void> => {
    const realPath = await realpath(path).catch(() => path);
    const mode = await stat(realPath).then(
        (found) => found.mode & 0o777,
        () => 0o600,
    );
    const temporaryPath = `${realPath}.${randomUUID().slice(0, 8)}.tmp`;

    try {
        await writeFile(temporaryPath, contents, { mode, flag: 'wx' });
        await rename(temporaryPath, realPath);
    } catch (error) {
        await rm(temporaryPath, { force: true });
        throw error;
    }
};

const formatEnvAssignment = (key: string, revealedText: string): string => {
    const isPlain = PLAIN_ENV_VALUE_PATTERN.test(revealedText);
    const quotedTexts = [
        ...(isPlain ? [revealedText] : []),
        `'${revealedText}'`,
        `"${revealedText.replace(/\n/g, '\\n')}"`,
        `\`${revealedText}\``,
    ];
    const assignment = quotedTexts
        .map((quotedText) => `${key}=${quotedText}`)
        .find((candidate) => parseEnv(candidate)[key] === revealedText);

    if (!assignment) throw new CommandError("This can't be written to a .env file as is. Save it without --as.");

    return assignment;
};

const escapeRegExp = (text: string): string => {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const describeExistingFile = (path: string): string => {
    return `${path} already exists, so it was left alone. Pick a new file, or name a key to write it into a .env file.`;
};
