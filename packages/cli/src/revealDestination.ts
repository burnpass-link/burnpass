import { access, constants, lstat, open, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { CommandError, createCommandError, type AudienceMessage } from './commandError.ts';
import { type Cli } from './cli.ts';
import { saveToCheckedEnvFile, saveToCheckedFile, type PathGuard } from './checkedFile.ts';
import { EnvFileIncompleteError, saveToEnvFile } from './envFile.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import {
    describeExistingFile,
    describeFolderInsteadOfFile,
    describeInvalidEnvKey,
    describeLockedEnvFile,
    describeLockedFolder,
    describeMissingFolder,
    describePathWithForbiddenCharacter,
    describeTooLongPath,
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

interface DestinationChecks {
    guard?: PathGuard;
    displayedPath?: string;
}

export type FileDestination = DestinationChecks &
    ({ kind: 'file'; path: string } | { kind: 'envFile'; path: string; key: string });

export type RevealedText = { kind: 'secret' | 'reply'; text: string };

export class ExistingFileError extends CommandError {
    constructor(path: string) {
        const { cli, mcp } = describeExistingFile(path);

        super(cli, mcp);
    }
}

export type RevealDestination = { kind: 'clipboard' } | { kind: 'terminal' } | FileDestination;

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const readFileDestination = (path: string, key: string | undefined): FileDestination => {
    if (key === undefined) {
        return { kind: 'file', path };
    }
    if (key.trim() === '') {
        throw createCommandError(EMPTY_SAVE_KEY_MESSAGE);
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
    await ensurePathIsUsable(destination.path, destination.displayedPath ?? destination.path);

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
        (keptPath, failure) => describeSaveFailure(destination.displayedPath ?? destination.path, keptPath, failure),
        unsavedTexts,
    );
};

export const describeSavedFile = (destination: FileDestination): string => {
    return describeSavedToFile(destination.path, destination.kind === 'envFile' ? destination.key : null);
};

const writeToFileDestination = async (revealedText: string, destination: FileDestination): Promise<void> => {
    switch (destination.kind) {
        case 'file':
            return saveToFile(destination.path, revealedText, destination.guard);
        case 'envFile':
            return destination.guard
                ? saveToCheckedEnvFile(destination.path, destination.key, revealedText, destination.guard)
                : saveToEnvFile(destination.path, destination.key, revealedText);
    }
};

const describeSaveFailure = (path: string, keptPath: string, failure: unknown): string | AudienceMessage => {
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

    return createCommandError(
        failure instanceof EnvFileIncompleteError
            ? describeLostReplyWithIncompleteFile(failure.path)
            : LOST_REPLY_MESSAGE,
    );
};

const keepTextWhenSavingFails = async (
    revealed: RevealedText,
    save: () => Promise<void>,
    describeKept: (keptPath: string, failure: unknown) => string | AudienceMessage,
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

    throw createCommandError(describeKept(keptPath, failure.error));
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

const ensurePathIsUsable = async (path: string, displayedPath: string): Promise<void> => {
    await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENAMETOOLONG') {
            throw new CommandError(describeTooLongPath(displayedPath));
        }
        if (error.code === 'ERR_INVALID_ARG_VALUE') {
            throw new CommandError(describePathWithForbiddenCharacter(displayedPath));
        }
    });
};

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

const createFileWithText = async (path: string, text: string): Promise<void> => {
    const createdFile = await open(path, 'wx', 0o600);

    try {
        await createdFile.writeFile(text).catch(async (error: unknown) => {
            await rm(path, { force: true }).catch(() => undefined);
            throw error;
        });
    } finally {
        await createdFile.close();
    }
};

const saveToFile = async (path: string, revealedText: string, guard: PathGuard | undefined): Promise<void> => {
    const save = guard ? saveToCheckedFile(path, revealedText, guard) : createFileWithText(path, revealedText);

    await save.catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'EEXIST' ? new ExistingFileError(path) : error;
    });
};
