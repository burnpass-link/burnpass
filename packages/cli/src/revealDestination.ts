import { access, constants, lstat, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { CommandError, refuseWith } from './commandError.ts';
import { type Cli } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import {
    describeExistingFile,
    describeFolderInsteadOfFile,
    describeInvalidEnvKey,
    describeLockedEnvFile,
    describeLockedFolder,
    describeMissingFolder,
    EMPTY_SAVE_KEY_MESSAGE,
    NO_CLIPBOARD_MESSAGE,
} from './inputMessages.ts';
import {
    describeClipboardFailure,
    describeCopiedToClipboard,
    describeFileSaveFailure,
    describeIncompleteFileSaveFailure,
    describeLostReplyWithIncompleteFile,
    describeLostSecretWithIncompleteFile,
    describeSavedToFile,
    LOST_REPLY_MESSAGE,
    LOST_SECRET_MESSAGE,
} from './outcomeMessages.ts';
import type { Terminal } from './terminal.ts';
import type { UnsavedTexts } from './unsavedTexts.ts';

export type FileDestination = { kind: 'file'; path: string } | { kind: 'envFile'; path: string; key: string };

export type RevealedText = { kind: 'secret' | 'reply'; text: string };

export class ExistingFileError extends CommandError {
    constructor(path: string) {
        const { cli, mcp } = describeExistingFile(path);

        super(cli, mcp);
    }
}

class UnquotableEnvValueError extends Error {}

class EnvFileIncompleteError extends Error {
    constructor(readonly path: string) {
        super('The .env file may be incomplete.');
    }
}

export type RevealDestination = { kind: 'clipboard' } | { kind: 'terminal' } | FileDestination;

const PLAIN_ENV_VALUE_PATTERN = /^[A-Za-z0-9_\-.:/@+=,]*$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const readFileDestination = (path: string, key: string | undefined): FileDestination => {
    if (key === undefined) {
        return { kind: 'file', path };
    }
    if (key.trim() === '') {
        throw refuseWith(EMPTY_SAVE_KEY_MESSAGE);
    }
    if (!ENV_KEY_PATTERN.test(key)) {
        throw new CommandError(describeInvalidEnvKey(key));
    }

    return { kind: 'envFile', path, key };
};

const isFileDestination = (destination: RevealDestination): destination is FileDestination => {
    return destination.kind === 'file' || destination.kind === 'envFile';
};

export const ensureDestinationIsReady = async (destination: RevealDestination, terminal: Terminal): Promise<void> => {
    const isClipboardMissing = destination.kind === 'clipboard' && !(await terminal.clipboard.isAvailable());

    if (isClipboardMissing) {
        throw new CommandError(NO_CLIPBOARD_MESSAGE);
    }
    if (isFileDestination(destination)) {
        await ensureFileDestinationIsReady(destination);
    }
};

export const ensureFileDestinationIsReady = async (destination: FileDestination): Promise<void> => {
    switch (destination.kind) {
        case 'file':
            await ensureFolderCanBeWritten(dirname(destination.path));
            return ensureNewFileCanBeCreated(destination.path);
        case 'envFile':
            return ensureEnvFileCanBeUpdated(destination.path);
    }
};

export const saveRevealedText = async (
    revealed: RevealedText,
    destination: RevealDestination,
    { terminal, unsavedTexts }: Pick<Cli, 'terminal' | 'unsavedTexts'>,
): Promise<void> => {
    switch (destination.kind) {
        case 'clipboard':
            await keepTextWhenSavingFails(
                revealed,
                () => terminal.clipboard.copyUntilCleared(revealed.text),
                describeClipboardFailure,
                unsavedTexts,
            );
            terminal.writeNotice(describeCopiedToClipboard(CLIPBOARD_CLEAR_DELAY_SECONDS));
            return;
        case 'terminal':
            terminal.writeOutput(revealed.text);
            return;
        case 'file':
        case 'envFile':
            await saveToFileDestination(revealed, destination, unsavedTexts);
            terminal.writeNotice(describeSavedFile(destination));
            return;
    }
};

export const saveToFileDestination = async (
    revealed: RevealedText,
    destination: FileDestination,
    unsavedTexts: UnsavedTexts,
): Promise<void> => {
    await keepTextWhenSavingFails(
        revealed,
        () => writeToFileDestination(revealed.text, destination),
        (keptPath, failure) => describeSaveFailure(destination.path, keptPath, failure),
        unsavedTexts,
    );
};

export const describeSavedFile = (destination: FileDestination): string => {
    return describeSavedToFile(destination.path, destination.kind === 'envFile' ? destination.key : null);
};

const writeToFileDestination = async (revealedText: string, destination: FileDestination): Promise<void> => {
    switch (destination.kind) {
        case 'file':
            return saveToFile(destination.path, revealedText);
        case 'envFile':
            return saveToEnvFile(destination.path, destination.key, revealedText);
    }
};

const describeSaveFailure = (path: string, keptPath: string, failure: unknown): string => {
    return failure instanceof EnvFileIncompleteError
        ? describeIncompleteFileSaveFailure(path, keptPath)
        : describeFileSaveFailure(path, keptPath);
};

const createLostTextError = (kind: RevealedText['kind'], failure: unknown): CommandError => {
    if (kind === 'secret') {
        return new CommandError(
            failure instanceof EnvFileIncompleteError
                ? describeLostSecretWithIncompleteFile(failure.path)
                : LOST_SECRET_MESSAGE,
        );
    }

    return refuseWith(
        failure instanceof EnvFileIncompleteError
            ? describeLostReplyWithIncompleteFile(failure.path)
            : LOST_REPLY_MESSAGE,
    );
};

const keepTextWhenSavingFails = async (
    revealed: RevealedText,
    save: () => Promise<void>,
    describeKept: (keptPath: string, failure: unknown) => string,
    unsavedTexts: UnsavedTexts,
): Promise<void> => {
    const failure = await save().then(
        () => null,
        (error: unknown) => ({ error }),
    );

    if (failure === null) {
        return;
    }

    const keptPath = await unsavedTexts.keep(revealed.text).catch(() => {
        throw createLostTextError(revealed.kind, failure.error);
    });

    throw new CommandError(describeKept(keptPath, failure.error));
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
        throw new CommandError(describeMissingFolder(folder));
    }

    await access(folder, constants.W_OK | constants.X_OK).catch(() => {
        throw new CommandError(describeLockedFolder(folder));
    });
};

const ensureNewFileCanBeCreated = async (path: string): Promise<void> => {
    if (await isFolder(path)) {
        throw new CommandError(describeFolderInsteadOfFile(path, 'secret.txt'));
    }
    if (await doesPathExist(path)) {
        throw new ExistingFileError(path);
    }
};

const ensureEnvFileCanBeUpdated = async (path: string): Promise<void> => {
    if (await isFolder(path)) {
        throw new CommandError(describeFolderInsteadOfFile(path, '.env'));
    }
    if (!(await doesPathExist(path))) {
        return ensureFolderCanBeWritten(dirname(path));
    }

    await access(path, constants.R_OK | constants.W_OK).catch(() => {
        throw new CommandError(describeLockedEnvFile(path));
    });
};

const readEnvFileContents = (path: string): Promise<string | null> =>
    readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
            return null;
        }

        throw error;
    });

const saveToFile = async (path: string, revealedText: string): Promise<void> => {
    await writeFile(path, revealedText, { mode: 0o600, flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'EEXIST' ? new ExistingFileError(path) : error;
    });
};

const saveToEnvFile = async (path: string, key: string, revealedText: string): Promise<void> => {
    const existingContents = await readEnvFileContents(path);
    const envFileContents = existingContents ?? '';
    const lines = envFileContents === '' ? [] : envFileContents.replace(/\n$/, '').split('\n');
    const assignment = formatEnvAssignment(key, revealedText);
    const keyAssignmentPattern = new RegExp(`^\\s*(export\\s+)?${escapeRegExp(key)}\\s*=`);
    const hasKey = lines.some((line) => keyAssignmentPattern.test(line));
    const updatedLines = hasKey
        ? lines.map((line) => (keyAssignmentPattern.test(line) ? assignment : line))
        : [...lines, assignment];

    const updatedContents = `${updatedLines.join('\n')}\n`;

    if (existingContents === null) {
        await writeFile(path, updatedContents, { mode: 0o600 }).catch(async (error: unknown) => {
            await rm(await findFileBehindLinks(path), { force: true }).catch(() => undefined);
            throw error;
        });
        return;
    }

    await writeFile(path, updatedContents, { mode: 0o600 }).catch(async (error: unknown) => {
        const wasPutBack = await writeFile(path, existingContents).then(
            () => true,
            () => false,
        );
        const isUnchanged = wasPutBack || (await readEnvFileContents(path).catch(() => null)) === existingContents;

        throw isUnchanged ? error : new EnvFileIncompleteError(path);
    });
};

const MAX_LINKS_TO_FOLLOW = 10;

const findFileBehindLinks = async (path: string): Promise<string> => {
    let current = path;

    for (let followed = 0; followed < MAX_LINKS_TO_FOLLOW; followed++) {
        const found = await lstat(current).catch(() => null);

        if (!found?.isSymbolicLink()) {
            return current;
        }

        current = resolve(dirname(current), await readlink(current));
    }

    return current;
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

    if (!assignment) {
        throw new UnquotableEnvValueError();
    }

    return assignment;
};

const escapeRegExp = (text: string): string => {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};
