import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

import { CommandError } from './cli.ts';
import {
    describeEmptyPassphraseVariable,
    describeKeyMissingFromEnvFile,
    EMPTY_KEY_MESSAGE,
    refuseWith,
} from './inputMessages.ts';
import type { Terminal } from './terminal.ts';

export type SecretFileSource = { kind: 'file'; path: string } | { kind: 'envFile'; path: string; key: string };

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
            return withoutTrailingNewline(await readFileContents(source.path));
        case 'envFile':
            return readEnvFileKey(source.path, source.key);
    }
};

const rejectEmptySecret = (secret: string): string => {
    if (secret === '') {
        throw new CommandError("The secret is empty, so there's nothing to share.");
    }

    return secret;
};

const readEnvironmentVariable = (name: string, env: NodeJS.ProcessEnv): string => {
    const variable = env[name];

    if (variable === undefined) {
        throw new CommandError(`The environment variable ${name} isn't set. Set it and run the command again.`);
    }

    return variable;
};

const readPassphraseVariable = (name: string, env: NodeJS.ProcessEnv): string => {
    const passphrase = readEnvironmentVariable(name, env);

    if (passphrase === '') {
        throw new CommandError(describeEmptyPassphraseVariable(name));
    }

    return passphrase;
};

const readEnvFileKey = async (path: string, key: string): Promise<string> => {
    if (key.trim() === '') {
        throw new CommandError(EMPTY_KEY_MESSAGE);
    }

    const variable = parseEnv(await readFileContents(path))[key];

    if (variable === undefined) {
        throw refuseWith(describeKeyMissingFromEnvFile(path, key));
    }

    return variable;
};

const readFileContents = async (path: string): Promise<string> => {
    return readFile(path, 'utf8').catch(() => {
        throw new CommandError(describeUnreadableFile(path));
    });
};

const readStdin = async (stdin: NodeJS.ReadableStream): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(Buffer.from(chunk));

    return withoutTrailingNewline(Buffer.concat(chunks).toString('utf8'));
};

const askForNewPassphrase = async ({ stdin, askHiddenQuestion }: Terminal): Promise<string> => {
    if (!stdin.isTTY) {
        throw new CommandError(
            "There's no terminal to type the passphrase in. Put it in an environment variable and use --passphrase-env NAME.",
        );
    }

    const passphrase = await askHiddenQuestion('Passphrase: ');

    if (passphrase === '') {
        throw new CommandError('The passphrase is empty. Leave out --passphrase to share without one.');
    }

    const confirmation = await askHiddenQuestion('Type the passphrase again: ');

    if (passphrase !== confirmation) {
        throw new CommandError("The two passphrases don't match. Run the command again.");
    }

    return passphrase;
};

const askForPassphraseToReveal = async ({ stdin, askHiddenQuestion }: Terminal): Promise<string> => {
    if (!stdin.isTTY) {
        throw new CommandError(
            "This secret needs a passphrase, and there's no terminal to type it in. Put it in an environment variable and use --passphrase-env NAME.",
        );
    }

    const passphrase = await askHiddenQuestion('Passphrase: ');
    if (passphrase === '') {
        throw new CommandError('The passphrase is empty. Run the command again and type it.');
    }

    return passphrase;
};

export const describeUnreadableFile = (path: string): string => {
    return `Couldn't read ${path}. Check that it exists and that you can open it.`;
};

const withoutTrailingNewline = (text: string): string => {
    return text.replace(/\r?\n$/, '');
};
