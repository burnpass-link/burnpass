import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import { CommandError, createCommandError } from './commandError.ts';
import {
    BLANK_LABEL_MESSAGE,
    describeNothingGiven,
    describeTooManyArguments,
    LABEL_NEEDS_QUOTES_MESSAGE,
    type LinkCommand,
} from './inputMessages.ts';
import {
    describeDashedOptionValue,
    describeEmptyOption,
    describeMissingOptionValue,
    describeOptionNeeding,
    describeOptionsTogether,
} from './optionErrors.ts';
import { readFileDestination, type RevealDestination } from './revealDestination.ts';
import type { PassphraseSource, PassphraseToRevealSource, SecretSource } from './secretInput.ts';

export const REVEAL_OPTIONS = {
    'save-to': { type: 'string' },
    as: { type: 'string' },
    print: { type: 'boolean' },
    'passphrase-env': { type: 'string' },
} as const;

const DASHED_ID_PATTERN = /^-[A-Za-z0-9_-]{21}$/;

export const moveDashedIdsAfterTheOptions = (args: string[], knownOptions: ParseArgsOptionsConfig): string[] => {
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
        args: hasDashedIds ? moveDashedIdsAfterTheOptions(args, options) : args,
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
            throw new CommandError(describeMissingOptionValue(name));
        }

        const typedValue = value ?? '';
        const isEmptyButNeeded = typedValue === '' && !optionsThatMayBeEmpty.includes(name);
        const isDashedValue = !isValueInline && isDashedWord(typedValue);

        if (isEmptyButNeeded) {
            throw new CommandError(describeEmptyOption(name));
        }
        if (isDashedValue) {
            throw new CommandError(describeDashedOptionValue(name, typedValue));
        }
        index += isValueInline ? 0 : 1;
    }
};

const readStringOptionName = (arg: string, options: ParseArgsOptionsConfig): string | null => {
    const name = readLongOptionName(arg);

    return isStringOption(name, options) ? name : null;
};

const isStringOption = (name: string | null, options: ParseArgsOptionsConfig): name is string => {
    return name !== null && options[name]?.type === 'string';
};

const isOptionOrStop = (arg: string, options: ParseArgsOptionsConfig): boolean => {
    const name = readLongOptionName(arg);

    return arg === '--' || (name !== null && name in options);
};

const isDashedWord = (arg: string): boolean => arg.startsWith('-') && arg !== '-';

const readLongOptionName = (arg: string): string | null => {
    return arg.startsWith('--') ? arg.slice(2).split('=')[0] : null;
};

export const readSingleArgument = (positionals: string[], command: LinkCommand): string => {
    const given = positionals.filter((positional) => positional.trim() !== '');

    if (given.length === 0) {
        throw createCommandError(describeNothingGiven(command));
    }
    if (given.length > 1) {
        throw new CommandError(describeTooManyArguments(command));
    }

    return given[0];
};

export const readRequestLabel = (positionals: string[]): string => {
    if (positionals.length === 0) {
        throw createCommandError(BLANK_LABEL_MESSAGE);
    }
    if (positionals.length > 1) {
        throw new CommandError(LABEL_NEEDS_QUOTES_MESSAGE);
    }

    return positionals[0];
};

export const readSecretSource = (options: { env?: string; file?: string; key?: string }): SecretSource => {
    const hasEnvAndFile = Boolean(options.env && options.file);
    const hasKeyWithoutFile = Boolean(options.key && !options.file);

    if (hasEnvAndFile) {
        throw new CommandError(describeOptionsTogether('--env', '--file'));
    }
    if (hasKeyWithoutFile) {
        throw new CommandError(describeOptionNeeding('--key', '--file'));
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
        throw new CommandError(describeOptionsTogether('--passphrase', '--passphrase-env'));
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
        throw new CommandError(describeOptionsTogether('--save-to', '--print'));
    }
    if (hasAsWithoutSaveTo) {
        throw new CommandError(describeOptionNeeding('--as', '--save-to'));
    }
    if (saveTo) {
        return readFileDestination(saveTo, key);
    }

    return shouldPrint ? { kind: 'terminal' } : { kind: 'clipboard' };
};
