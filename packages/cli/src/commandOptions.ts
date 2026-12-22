import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import { CommandError } from './cli.ts';
import { HELP_HINT } from './optionErrors.ts';
import { readFileDestination, type RevealDestination } from './revealDestination.ts';
import type { PassphraseSource, PassphraseToRevealSource, SecretSource } from './secretInput.ts';

const REQUEST_EXAMPLE = 'burnpass request "Stripe API key"';

export const REVEAL_OPTIONS = {
    'save-to': { type: 'string' },
    as: { type: 'string' },
    print: { type: 'boolean' },
    'passphrase-env': { type: 'string' },
} as const;

export const SHARE_TAKES_NOTHING_MESSAGE =
    "share doesn't take anything after it. To share a secret, type it when asked, pipe it in, or use --env or --file.";
export const PASSPHRASE_TAKES_NOTHING_MESSAGE =
    "share doesn't take anything after it. --passphrase asks for the passphrase when you run it. Use --passphrase-env NAME to read it from an environment variable.";

const DASHED_ID_PATTERN = /^-[A-Za-z0-9_-]{21}$/;

export const REVEAL_ARGUMENT_MESSAGES = {
    command: 'reveal',
    whenMissing: 'Add the link you were sent, like: burnpass reveal LINK',
};
export const DESTROY_ARGUMENT_MESSAGES = {
    command: 'destroy',
    whenMissing: 'Add the link burnpass share printed, or the ID it gave you.',
};
export const CANCEL_ARGUMENT_MESSAGES = {
    command: 'cancel',
    whenMissing: 'Add the ID burnpass request gave you.',
};

export const readDashedIdsAfterTheOptions = (args: string[], knownOptions: ParseArgsOptionsConfig): string[] => {
    if (args.includes('--')) {
        return args;
    }

    const isDashedId = (arg: string, index: number) =>
        DASHED_ID_PATTERN.test(arg) && !isLongOptionWaitingForValue(args[index - 1], knownOptions);

    return [
        ...args.filter((arg, index) => !isDashedId(arg, index)),
        '--',
        ...args.filter((arg, index) => isDashedId(arg, index)),
    ];
};

const isLongOptionWaitingForValue = (arg: string | undefined, knownOptions: ParseArgsOptionsConfig): boolean => {
    const name = arg === undefined ? null : readLongOptionName(arg);

    return name !== null && knownOptions[name]?.type === 'string' && !arg?.includes('=');
};

export const parseOptions = <Options extends ParseArgsOptionsConfig>(
    args: string[],
    options: Options,
    { mayBeEmpty = [], hasDashedIds = false }: { mayBeEmpty?: string[]; hasDashedIds?: boolean } = {},
) => {
    refuseUnusableOptionValues(args, options, mayBeEmpty);

    return parseArgs({
        args: hasDashedIds ? readDashedIdsAfterTheOptions(args, options) : args,
        allowPositionals: true,
        options,
    });
};

const refuseUnusableOptionValues = (
    args: string[],
    options: ParseArgsOptionsConfig,
    optionsThatMayBeEmpty: string[],
): void => {
    for (let index = 0; index < args.length; index++) {
        const name = readStringOptionName(args[index], options);

        if (args[index] === '--') {
            return;
        }
        if (name === null) {
            continue;
        }

        const isValueInline = args[index].includes('=');
        const value = isValueInline ? args[index].slice(args[index].indexOf('=') + 1) : args[index + 1];
        const isValueMissing = value === undefined || (!isValueInline && isOptionOrStop(value, options));

        if (isValueMissing) {
            throw new CommandError(`--${name} needs a value after it. ${HELP_HINT}`);
        }

        const typedValue = value ?? '';
        const isEmptyButNeeded = typedValue === '' && !optionsThatMayBeEmpty.includes(name);
        const isDashedValue = !isValueInline && isDashedWord(typedValue);

        if (isEmptyButNeeded) {
            throw new CommandError(`--${name} is empty. It needs a value. ${HELP_HINT}`);
        }
        if (isDashedValue) {
            throw new CommandError(
                `--${name} can't take a value that starts with a dash. Write --${name}=${typedValue} instead.`,
            );
        }
        index += isValueInline ? 0 : 1;
    }
};

const readStringOptionName = (arg: string, options: ParseArgsOptionsConfig): string | null => {
    const name = readLongOptionName(arg);

    return name !== null && options[name]?.type === 'string' ? name : null;
};

const isOptionOrStop = (arg: string, options: ParseArgsOptionsConfig): boolean => {
    const name = readLongOptionName(arg);

    return arg === '--' || (name !== null && name in options);
};

const isDashedWord = (arg: string): boolean => arg.startsWith('-') && arg !== '-';

const readLongOptionName = (arg: string): string | null => {
    return arg.startsWith('--') ? arg.slice(2).split('=')[0] : null;
};

export const readSingleArgument = (
    positionals: string[],
    { command, whenMissing }: { command: string; whenMissing: string },
): string => {
    if (positionals.length === 0) {
        throw new CommandError(whenMissing);
    }
    if (positionals.length > 1) {
        throw new CommandError(`burnpass ${command} takes one link or ID at a time.`);
    }

    return positionals[0];
};

export const readRequestLabel = (positionals: string[]): string => {
    if (positionals.length === 0) {
        throw new CommandError(`Say what you're asking for, like: ${REQUEST_EXAMPLE}`);
    }
    if (positionals.length > 1) {
        throw new CommandError(`Put what you're asking for in quotes, like: ${REQUEST_EXAMPLE}`);
    }

    return positionals[0];
};

export const readSecretSource = (options: { env?: string; file?: string; key?: string }): SecretSource => {
    const hasEnvAndFile = Boolean(options.env && options.file);
    const hasKeyWithoutFile = Boolean(options.key && !options.file);

    if (hasEnvAndFile) {
        throw new CommandError('Use either --env or --file, not both.');
    }
    if (hasKeyWithoutFile) {
        throw new CommandError('--key picks one entry from a .env file, so add --file PATH.');
    }
    if (options.env) {
        return { kind: 'env', name: options.env };
    }
    if (options.file) {
        return options.key
            ? { kind: 'envFile', path: options.file, key: options.key }
            : { kind: 'file', path: options.file };
    }

    return { kind: 'terminal' };
};

export const readPassphraseSource = (options: {
    passphrase?: boolean;
    'passphrase-env'?: string;
}): PassphraseSource => {
    const passphraseEnv = options['passphrase-env'];

    const hasBothPassphraseOptions = Boolean(options.passphrase && passphraseEnv);

    if (hasBothPassphraseOptions) {
        throw new CommandError('Use either --passphrase or --passphrase-env, not both.');
    }
    if (passphraseEnv) {
        return { kind: 'env', name: passphraseEnv };
    }

    return options.passphrase ? { kind: 'terminal' } : { kind: 'none' };
};

export const readPassphraseToRevealSource = (passphraseEnv: string | undefined): PassphraseToRevealSource => {
    return passphraseEnv ? { kind: 'env', name: passphraseEnv } : { kind: 'terminal' };
};

export const readRevealDestination = ({
    'save-to': saveTo,
    as: key,
    print: shouldPrint,
}: {
    'save-to'?: string;
    as?: string;
    print?: boolean;
}): RevealDestination => {
    const hasBothSaveToAndPrint = Boolean(shouldPrint && saveTo);
    const hasAsWithoutSaveTo = Boolean(key && !saveTo);

    if (hasBothSaveToAndPrint) {
        throw new CommandError('Use either --save-to or --print, not both.');
    }
    if (hasAsWithoutSaveTo) {
        throw new CommandError('--as sets the name to save the secret under in a .env file, so add --save-to PATH.');
    }
    if (saveTo) {
        return readFileDestination(saveTo, key);
    }

    return shouldPrint ? { kind: 'terminal' } : { kind: 'clipboard' };
};
