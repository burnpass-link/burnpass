import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

import { readCheckedFile, type PathGuard } from './checkedFile.ts';
import { CommandError, createCommandError } from './commandError.ts';
import {
    describeEmptyVariable,
    describeFileNotFound,
    describeKeyNotFound,
    describeUnreadableFile,
    describeUnsetVariable,
    EMPTY_PASSPHRASE_MESSAGE,
    EMPTY_SECRET_MESSAGE,
    EMPTY_SHARE_KEY_MESSAGE,
    PASSPHRASE_NEEDS_TERMINAL_MESSAGE,
    PASSPHRASES_DIFFER_MESSAGE,
    REVEAL_PASSPHRASE_NEEDS_TERMINAL_MESSAGE,
} from './inputMessages.ts';
import type { Terminal } from './terminal.ts';

export type SecretFileSource = { guard?: PathGuard } & (
    | { kind: 'file'; path: string }
    | { kind: 'envFile'; path: string; key: string }
);

export type SecretSource = { kind: 'terminal' } | { kind: 'env'; name: string } | SecretFileSource;

export type PassphraseSource = { kind: 'none' } | { kind: 'terminal' } | { kind: 'env'; name: string };

export type PassphraseToRevealSource = { kind: 'terminal' } | { kind: 'env'; name: string };

export const readSecret = async (source: SecretSource, terminal: Terminal): Promise<string> => {
    return rejectEmptySecret(await readSecretFrom(source, terminal));
};

export const readSecretFile = async (source: SecretFileSource): Promise<string> => {
    return rejectEmptySecret(await readSecretFileContents(source));
};

export const readPassphrase = async (source: PassphraseSource, terminal: Terminal): Promise<string> => {
    switch (source.kind) {
        case 'none':
            return '';
        case 'env':
            return readPassphraseVariable(source.name, terminal.env);
        case 'terminal':
            return askForNewPassphrase(terminal);
    }
};

export const readPassphraseToReveal = async (source: PassphraseToRevealSource, terminal: Terminal): Promise<string> => {
    switch (source.kind) {
        case 'env':
            return readPassphraseVariable(source.name, terminal.env);
        case 'terminal':
            return askForPassphraseToReveal(terminal);
    }
};

const readSecretFrom = async (source: SecretSource, terminal: Terminal): Promise<string> => {
    switch (source.kind) {
        case 'env':
            return readEnvironmentVariable(source.name, terminal.env);
        case 'file':
        case 'envFile':
            return readSecretFileContents(source);
        case 'terminal':
            return terminal.stdin.isTTY ? terminal.askHiddenQuestion('Secret: ') : readStdin(terminal.stdin);
    }
};

const readSecretFileContents = async (source: SecretFileSource): Promise<string> => {
    switch (source.kind) {
        case 'file':
            return withoutTrailingNewline(await readFileContents(source.path, source.guard));
        case 'envFile':
            return readEnvFileKey(source.path, source.key, source.guard);
    }
};

export const rejectEmptySecret = (secret: string): string => {
    if (secret === '') {
        throw new CommandError(EMPTY_SECRET_MESSAGE);
    }

    return secret;
};

const readEnvironmentVariable = (name: string, env: NodeJS.ProcessEnv): string => {
    const variable = env[name];

    if (variable === undefined) {
        throw new CommandError(describeUnsetVariable(name));
    }

    return variable;
};

const readPassphraseVariable = (name: string, env: NodeJS.ProcessEnv): string => {
    const passphrase = readEnvironmentVariable(name, env);

    if (passphrase === '') {
        throw new CommandError(describeEmptyVariable(name));
    }

    return passphrase;
};

const readEnvFileKey = async (path: string, key: string, guard: PathGuard | undefined): Promise<string> => {
    if (key.trim() === '') {
        throw createCommandError(EMPTY_SHARE_KEY_MESSAGE);
    }

    const variable = parseEnv(await readFileContents(path, guard))[key];

    if (variable === undefined) {
        throw new CommandError(describeKeyNotFound(path, key));
    }

    return variable;
};

const readFileContents = async (path: string, guard: PathGuard | undefined): Promise<string> => {
    const contents = guard ? readCheckedFile(path, guard) : readFile(path, 'utf8');

    return contents.catch((error: NodeJS.ErrnoException) => {
        if (error instanceof CommandError) {
            throw error;
        }

        throw new CommandError(error.code === 'ENOENT' ? describeFileNotFound(path) : describeUnreadableFile(path));
    });
};

const readStdin = async (stdin: NodeJS.ReadableStream): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(Buffer.from(chunk));

    return withoutTrailingNewline(Buffer.concat(chunks).toString('utf8'));
};

const askForNewPassphrase = async ({ stdin, askHiddenQuestion }: Terminal): Promise<string> => {
    if (!stdin.isTTY) {
        throw new CommandError(PASSPHRASE_NEEDS_TERMINAL_MESSAGE);
    }

    const passphrase = await askHiddenQuestion('Passphrase: ');

    if (passphrase === '') {
        throw new CommandError(EMPTY_PASSPHRASE_MESSAGE);
    }

    const confirmation = await askHiddenQuestion('Type the passphrase again: ');

    if (passphrase !== confirmation) {
        throw new CommandError(PASSPHRASES_DIFFER_MESSAGE);
    }

    return passphrase;
};

const askForPassphraseToReveal = async ({ stdin, askHiddenQuestion }: Terminal): Promise<string> => {
    if (!stdin.isTTY) {
        throw new CommandError(REVEAL_PASSPHRASE_NEEDS_TERMINAL_MESSAGE);
    }

    const passphrase = await askHiddenQuestion('Passphrase: ');
    if (passphrase === '') {
        throw new CommandError(EMPTY_PASSPHRASE_MESSAGE);
    }

    return passphrase;
};

const withoutTrailingNewline = (text: string): string => {
    return text.replace(/\r?\n$/, '');
};
