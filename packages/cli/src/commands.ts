import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import packageJson from '../package.json' with { type: 'json' };
import { CommandError, createCli, describeFailure } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import { describeExpiry, readExpiry } from './expiry.ts';
import { readPastedLink, refuseLink } from './pastedLinks.ts';
import { readFileDestination, type RevealDestination } from './revealDestination.ts';
import { cancelSecretRequest, requestSecret, revealReply, SECRET_REQUEST_CANCELLED_MESSAGE } from './secretRequests.ts';
import { destroySecret, revealSecret, SECRET_DESTROYED_MESSAGE, shareSecret } from './secrets.ts';
import {
    readPassphrase,
    readSecret,
    type PassphraseSource,
    type PassphraseToRevealSource,
    type SecretSource,
} from './secretInput.ts';
import type { Terminal } from './terminal.ts';

type Command = (args: string[], terminal: Terminal) => Promise<void>;
const HELP_COMMANDS = new Set(['help', '--help', '-h']);
const VERSION_COMMANDS = new Set(['version', '--version', '-v']);

const USAGE = `Send passwords and other secrets in links that open once. Everything is encrypted on this computer.

Send a secret
  burnpass share [--env NAME | --file PATH [--key NAME]] [--expires 1h|1d|3d|7d] [--passphrase | --passphrase-env NAME]
      Prints a link to send. It opens once.
  burnpass destroy <link or ID>
      Deletes a secret you sent, before anyone opens it. Run it on the computer that sent it.

Open a secret someone sent you
  burnpass reveal <link> [--save-to PATH [--as NAME] | --print] [--passphrase-env NAME]

Ask someone for a secret
  burnpass request "<what you need>" [--name "Your name"] [--expires 1h|1d|3d|7d]
      Prints a link to send them, and an ID.
  burnpass reveal <ID or reply link> [--save-to PATH [--as NAME] | --print]
      Opens their answer. Run it on the computer that made the request.
  burnpass cancel <ID or reply link>
      Cancels the request, so the link you sent stops working.

  burnpass mcp [--folder PATH]...

Examples:
  burnpass share < password.txt
  burnpass share --file .env --key DB_PASSWORD --expires 1h
  burnpass request "Stripe API key" --name "Sam from Northwind"
  burnpass reveal ID --save-to .env --as STRIPE_API_KEY
  burnpass reveal https://burnpass.link/s/abc123#key --save-to .env --as DB_PASSWORD

With no --env or --file, share reads the secret from stdin, or asks for it in the terminal.
With no --save-to, reveal copies to your clipboard and clears it after ${CLIPBOARD_CLEAR_DELAY_SECONDS} seconds. Add --print to show it instead.
burnpass mcp runs a local MCP server for AI tools. It only reads and writes files inside --folder, which defaults to the current folder.
Set BURNPASS_ORIGIN to use another BurnPass server.`;

const REVEAL_OPTIONS = {
    'save-to': { type: 'string' },
    as: { type: 'string' },
    print: { type: 'boolean' },
    'passphrase-env': { type: 'string' },
} as const;

const SHARE_TAKES_NOTHING_MESSAGE =
    "share doesn't take anything after it. To share a secret, type it when asked, pipe it in, or use --env or --file.";
const PASSPHRASE_TAKES_NOTHING_MESSAGE =
    "share doesn't take anything after it. --passphrase asks for the passphrase when you run it. Use --passphrase-env NAME to read it from an environment variable.";

const DASHED_ID_PATTERN = /^-[A-Za-z0-9_-]{21}$/;

const HELP_HINT = 'Run burnpass help to see the options.';
const REQUEST_EXAMPLE = 'burnpass request "Stripe API key"';

const REVEAL_ARGUMENT_MESSAGES = {
    command: 'reveal',
    whenMissing: 'Add the link you were sent, like: burnpass reveal LINK',
};
const DESTROY_ARGUMENT_MESSAGES = {
    command: 'destroy',
    whenMissing: 'Add the link burnpass share printed, or the ID it gave you.',
};
const CANCEL_ARGUMENT_MESSAGES = {
    command: 'cancel',
    whenMissing: 'Add the ID burnpass request gave you.',
};

export const runBurnPass = async (args: string[], terminal: Terminal): Promise<number> => {
    const [commandName = 'help', ...commandArgs] = args;

    try {
        await runCommand(commandName, commandArgs, terminal);
        return 0;
    } catch (error) {
        terminal.writeNotice(describeError(error));
        return 1;
    }
};

const runShare: Command = async (args, terminal) => {
    const { values: options, positionals } = parseOptions(args, {
        env: { type: 'string' },
        file: { type: 'string' },
        key: { type: 'string' },
        expires: { type: 'string' },
        passphrase: { type: 'boolean' },
        'passphrase-env': { type: 'string' },
    });

    if (positionals.length > 0) {
        throw new CommandError(options.passphrase ? PASSPHRASE_TAKES_NOTHING_MESSAGE : SHARE_TAKES_NOTHING_MESSAGE);
    }

    const secretSource = readSecretSource(options);
    const passphraseSource = readPassphraseSource(options);
    const expiresIn = readExpiry(options.expires);
    const cli = createCli(terminal);
    const shared = await shareSecret(
        {
            secret: await readSecret(secretSource, terminal),
            passphrase: await readPassphrase(passphraseSource, terminal),
            expiresIn,
        },
        cli,
    );

    terminal.writeOutput(shared.shareLink);
    terminal.writeNotice(
        `Send this link to the person who needs the secret. It opens once, and it expires ${describeExpiry(shared.expiresIn)}.`,
    );
    terminal.writeNotice(`To destroy the secret before then, run: burnpass destroy ${shared.secretId}`);
};

const runDestroy: Command = async (args, terminal) => {
    const { positionals } = parseArgs({ args: readDashedIdsAfterTheOptions(args, {}), allowPositionals: true });

    await destroySecret(readSingleArgument(positionals, DESTROY_ARGUMENT_MESSAGES), createCli(terminal));
    terminal.writeNotice(SECRET_DESTROYED_MESSAGE);
};

const runRequest: Command = async (args, terminal) => {
    const { values: options, positionals } = parseOptions(
        args,
        { name: { type: 'string' }, expires: { type: 'string' } },
        { mayBeEmpty: ['name'] },
    );

    const label = readRequestLabel(positionals);
    const requested = await requestSecret(
        { label, requesterName: options.name ?? '', expiresIn: readExpiry(options.expires) },
        createCli(terminal),
    );

    terminal.writeOutput(requested.requestLink);
    terminal.writeNotice(
        `Send this link to the person you're asking for the secret. It expires ${describeExpiry(requested.expiresIn)}.`,
    );
    terminal.writeNotice(
        `When they've replied, run this on this computer to open it: burnpass reveal ${requested.secretRequestId}`,
    );
};

const runReveal: Command = async (args, terminal) => {
    const { values: options, positionals } = parseOptions(args, REVEAL_OPTIONS, { hasDashedIds: true });
    const text = readSingleArgument(positionals, REVEAL_ARGUMENT_MESSAGES);
    const destination = readRevealDestination(options);
    const passphraseEnv = options['passphrase-env'];
    const cli = createCli(terminal);
    const pasted = readPastedLink(text, cli.origin);

    switch (pasted.kind) {
        case 'shareLink':
            return revealSecret(pasted.shareLink, readPassphraseToRevealSource(passphraseEnv), destination, cli);
        case 'replyLink':
        case 'id':
            if (passphraseEnv) {
                throw new CommandError('--passphrase-env only works with a share link. A reply has no passphrase.');
            }

            return revealReply(pasted, destination, cli);
        default:
            throw refuseLink(pasted, cli.origin, 'reveal');
    }
};

const runCancel: Command = async (args, terminal) => {
    const { positionals } = parseArgs({ args: readDashedIdsAfterTheOptions(args, {}), allowPositionals: true });

    await cancelSecretRequest(readSingleArgument(positionals, CANCEL_ARGUMENT_MESSAGES), createCli(terminal));
    terminal.writeNotice(SECRET_REQUEST_CANCELLED_MESSAGE);
};

const runMcp: Command = async (args, terminal) => {
    const { values: options, positionals } = parseOptions(args, { folder: { type: 'string', multiple: true } });

    if (positionals.length > 0) {
        throw new CommandError("mcp doesn't take anything after it. Use --folder PATH to allow a folder.");
    }

    const { serveBurnPassMcp } = await import('./mcp/server.ts');

    await serveBurnPassMcp(options.folder ?? [process.cwd()], terminal.env);
};

const COMMAND_BY_NAME = new Map<string, Command>([
    ['share', runShare],
    ['destroy', runDestroy],
    ['request', runRequest],
    ['reveal', runReveal],
    ['cancel', runCancel],
    ['mcp', runMcp],
]);

const runCommand = async (commandName: string, commandArgs: string[], terminal: Terminal): Promise<void> => {
    if (HELP_COMMANDS.has(commandName)) {
        return terminal.writeOutput(USAGE);
    }
    if (VERSION_COMMANDS.has(commandName)) {
        return terminal.writeOutput(packageJson.version);
    }

    const command = COMMAND_BY_NAME.get(commandName);
    if (!command) {
        throw new CommandError(`There's no "${commandName}" command. Run burnpass help to see them.`);
    }

    await command(commandArgs, terminal);
};

const readDashedIdsAfterTheOptions = (args: string[], knownOptions: ParseArgsOptionsConfig): string[] => {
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

const parseOptions = <Options extends ParseArgsOptionsConfig>(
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

const readSingleArgument = (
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

const readRequestLabel = (positionals: string[]): string => {
    if (positionals.length === 0) {
        throw new CommandError(`Say what you're asking for, like: ${REQUEST_EXAMPLE}`);
    }
    if (positionals.length > 1) {
        throw new CommandError(`Put what you're asking for in quotes, like: ${REQUEST_EXAMPLE}`);
    }

    return positionals[0];
};

const readSecretSource = (options: { env?: string; file?: string; key?: string }): SecretSource => {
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

const readPassphraseSource = (options: { passphrase?: boolean; 'passphrase-env'?: string }): PassphraseSource => {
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

const readPassphraseToRevealSource = (passphraseEnv: string | undefined): PassphraseToRevealSource => {
    return passphraseEnv ? { kind: 'env', name: passphraseEnv } : { kind: 'terminal' };
};

const readRevealDestination = ({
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

const describeError = (error: unknown): string => {
    return isArgumentError(error) ? describeArgumentError(error) : describeFailure(error);
};

const describeArgumentError = (error: ArgumentError): string => {
    const optionName = /'(--?[\w-]+)/.exec(error.message)?.[1];

    if (!optionName) {
        return `${error.message}\n${HELP_HINT}`;
    }
    if (isUnknownOption(error)) {
        return `There's no option ${optionName}. ${HELP_HINT}`;
    }
    if (isOptionGivenAValueItDoesNotTake(error)) {
        return `${optionName} doesn't take a value. ${HELP_HINT}`;
    }

    return `${error.message}\n${HELP_HINT}`;
};

const isUnknownOption = (error: ArgumentError): boolean => error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION';

const isOptionGivenAValueItDoesNotTake = (error: ArgumentError): boolean => {
    return error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && error.message.includes('does not take an argument');
};

type ArgumentError = Error & { code: string };

const isArgumentError = (error: unknown): error is ArgumentError => {
    return error instanceof Error && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS');
};
