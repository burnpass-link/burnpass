import { access, constants, lstat, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { CommandError, type Cli } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import { EMPTY_KEY_MESSAGE } from './inputMessages.ts';
import type { Terminal } from './terminal.ts';
import type { UnsavedTexts } from './unsavedTexts.ts';

export type FileDestination = { kind: 'file'; path: string } | { kind: 'envFile'; path: string; key: string };

export type RevealedText = { kind: 'secret' | 'reply'; text: string };

export class ExistingFileError extends CommandError {
    constructor(path: string) {
        super(
            `${path} already exists. Use a new file name, or add --as NAME to add the secret to it as NAME.`,
            `${path} already exists. Use a new file name, or give a key to add the secret to it.`,
        );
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
        throw new CommandError(EMPTY_KEY_MESSAGE);
    }
    if (!ENV_KEY_PATTERN.test(key)) {
        throw new CommandError(
            `${key} can't be used as a name in a .env file. Use letters, digits and _, and don't start with a digit.`,
        );
    }

    return { kind: 'envFile', path, key };
};

const isFileDestination = (destination: RevealDestination): destination is FileDestination => {
    return destination.kind === 'file' || destination.kind === 'envFile';
};

export const ensureDestinationIsReady = async (destination: RevealDestination, terminal: Terminal): Promise<void> => {
    const isClipboardMissing = destination.kind === 'clipboard' && !(await terminal.clipboard.isAvailable());

    if (isClipboardMissing) {
        throw new CommandError(
            "Can't reach a clipboard here. Add --save-to PATH to save the secret to a file, or --print to show it in the terminal.",
        );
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
                (keptPath) =>
                    `Couldn't copy the secret to your clipboard. It's been saved to ${keptPath} instead. Copy the secret and delete the file.`,
                unsavedTexts,
            );
            terminal.writeNotice(
                `Copied the secret to your clipboard. It will clear in ${CLIPBOARD_CLEAR_DELAY_SECONDS} seconds.`,
            );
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
        (keptPath, failure) => describeFileSaveFailure(destination.path, keptPath, failure),
        unsavedTexts,
    );
};

export const describeSavedFile = (destination: FileDestination): string => {
    switch (destination.kind) {
        case 'file':
            return `Saved the secret to ${destination.path}.`;
        case 'envFile':
            return `Saved the secret to ${destination.path} as ${destination.key}.`;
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

const describeFileSaveFailure = (path: string, keptPath: string, failure: unknown): string => {
    if (failure instanceof EnvFileIncompleteError) {
        return `Couldn't save the secret to ${path}, and the file may be incomplete. The secret has been saved to ${keptPath} instead. Copy it, then delete ${keptPath}.`;
    }

    return `Couldn't save the secret to ${path}. It's been saved to ${keptPath} instead. Copy the secret and delete the file.`;
};

const LOST_MESSAGE_BY_KIND: Record<RevealedText['kind'], string> = {
    secret: "The secret was opened but couldn't be saved. Ask the sender for a new link.",
    reply: "The reply was opened but couldn't be saved. Create a new request and ask them to reply again.",
};

const LOST_WITH_INCOMPLETE_FILE_MESSAGE_BY_KIND: Record<RevealedText['kind'], (path: string) => string> = {
    secret: (path) =>
        `The secret was opened but couldn't be saved, and ${path} may be incomplete. Ask the sender for a new link.`,
    reply: (path) =>
        `The reply was opened but couldn't be saved, and ${path} may be incomplete. Create a new request and ask them to reply again.`,
};

const describeLostText = (kind: RevealedText['kind'], failure: unknown): string => {
    return failure instanceof EnvFileIncompleteError
        ? LOST_WITH_INCOMPLETE_FILE_MESSAGE_BY_KIND[kind](failure.path)
        : LOST_MESSAGE_BY_KIND[kind];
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
        throw new CommandError(describeLostText(revealed.kind, failure.error));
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
        throw new CommandError(`The folder ${folder} doesn't exist. Create or choose a different path.`);
    }

    await access(folder, constants.W_OK | constants.X_OK).catch(() => {
        throw new CommandError(`Can't write to the folder ${folder}. Check the folder's permissions and try again.`);
    });
};

const ensureNewFileCanBeCreated = async (path: string): Promise<void> => {
    if (await isFolder(path)) {
        throw new CommandError(`Not a valid file name: ${path} is a folder. Try ${join(path, 'secret.txt')}`);
    }
    if (await doesPathExist(path)) {
        throw new ExistingFileError(path);
    }
};

const ensureEnvFileCanBeUpdated = async (path: string): Promise<void> => {
    if (await isFolder(path)) {
        throw new CommandError(`Not a valid file name: ${path} is a folder. Try ${join(path, '.env')}`);
    }
    if (!(await doesPathExist(path))) {
        return ensureFolderCanBeWritten(dirname(path));
    }

    await access(path, constants.R_OK | constants.W_OK).catch(() => {
        throw new CommandError(`Can't read and write ${path}. Check the file's permissions and try again.`);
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
