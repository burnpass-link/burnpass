import { access, readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

import { CommandError } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import type { Terminal } from './terminal.ts';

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
    if (destination.kind !== 'file') return;

    const doesFileExist = await access(destination.path).then(
        () => true,
        () => false,
    );

    if (doesFileExist) throw new CommandError(describeExistingFile(destination.path));
};

export const saveRevealedText = async (
    revealedText: string,
    destination: RevealDestination,
    terminal: Terminal,
): Promise<void> => {
    switch (destination.kind) {
        case 'clipboard':
            await terminal.clipboard.copyUntilCleared(revealedText).catch(() => {
                throw new CommandError(
                    "Couldn't copy it to the clipboard, and it can't be revealed again. Ask for it again and use --save-to.",
                );
            });
            terminal.writeNotice(`Copied it to your clipboard. It clears in ${CLIPBOARD_CLEAR_DELAY_SECONDS} seconds.`);
            return;
        case 'terminal':
            terminal.writeOutput(revealedText);
            return;
        case 'file':
        case 'envFile':
            await saveToFileDestination(revealedText, destination);
            terminal.writeNotice(describeSavedFile(destination));
            return;
    }
};

export const saveToFileDestination = async (revealedText: string, destination: FileDestination): Promise<void> => {
    switch (destination.kind) {
        case 'file':
            return saveToFile(destination.path, revealedText);
        case 'envFile':
            return saveToEnvFile(destination.path, destination.key, revealedText);
    }
};

export const describeSavedFile = (destination: FileDestination): string => {
    switch (destination.kind) {
        case 'file':
            return `Saved it to ${destination.path}.`;
        case 'envFile':
            return `Saved it to ${destination.path} as ${destination.key}.`;
    }
};

const saveToFile = async (path: string, revealedText: string): Promise<void> => {
    await writeFile(path, revealedText, { mode: 0o600, flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'EEXIST' ? new CommandError(describeExistingFile(path)) : error;
    });
};

const saveToEnvFile = async (path: string, key: string, revealedText: string): Promise<void> => {
    const envFileContents = await readFile(path, 'utf8').catch(() => '');
    const lines = envFileContents === '' ? [] : envFileContents.replace(/\n$/, '').split('\n');
    const assignment = formatEnvAssignment(key, revealedText);
    const keyAssignmentPattern = new RegExp(`^\\s*(export\\s+)?${escapeRegExp(key)}\\s*=`);
    const hasKey = lines.some((line) => keyAssignmentPattern.test(line));
    const updatedLines = hasKey
        ? lines.map((line) => (keyAssignmentPattern.test(line) ? assignment : line))
        : [...lines, assignment];

    await writeFile(path, `${updatedLines.join('\n')}\n`, { mode: 0o600 });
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
