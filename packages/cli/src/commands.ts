import { parseArgs } from 'node:util';

import packageJson from '../package.json' with { type: 'json' };
import { CommandError } from './commandError.ts';
import { createCli } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import {
    REVEAL_OPTIONS,
    parseOptions,
    moveDashedIdsAfterTheOptions,
    readPassphraseSource,
    readPassphraseToRevealSource,
    readRequestLabel,
    readRevealDestination,
    readSecretSource,
    readSingleArgument,
} from './commandOptions.ts';
import { readExpiry } from './expiry.ts';
import { describeFailure } from './failures.ts';
import { PASSPHRASE_ENV_NEEDS_SHARE_LINK_MESSAGE } from './inputMessages.ts';
import {
    describeHowToDestroy,
    describeHowToOpenReply,
    describeSecretRequested,
    describeSecretShared,
    SECRET_DESTROYED_MESSAGE,
    SECRET_REQUEST_CANCELLED_MESSAGE,
} from './outcomeMessages.ts';
import {
    describeUnknownCommand,
    MCP_TAKES_NO_ARGUMENTS_MESSAGE,
    SHARE_PASSPHRASE_TAKES_NO_ARGUMENTS_MESSAGE,
    SHARE_TAKES_NO_ARGUMENTS_MESSAGE,
} from './optionErrors.ts';
import { readPastedLink, createLinkError } from './pastedLinks.ts';
import { cancelSecretRequest, requestSecret, revealReply } from './secretRequests.ts';
import { destroySecret, revealSecret, shareSecret } from './secrets.ts';
import { readPassphrase, readSecret } from './secretInput.ts';
import type { Terminal } from './terminal.ts';

type Command = (args: string[], terminal: Terminal) => Promise<void>;
const HELP_COMMANDS = new Set(['help', '--help', '-h']);
const HELP_OPTIONS = new Set(['--help', '-h']);
const VERSION_COMMANDS = new Set(['version', '--version', '-v']);

const USAGE = `Send passwords and other secrets in links that open once. Everything is encrypted on this computer.

Send a secret
  burnpass share [--env NAME | --file PATH [--key NAME]] [--expires 1h|1d|3d|7d] [--passphrase | --passphrase-env NAME]
      Prints a link to send. It opens once.
  burnpass destroy <link or ID>
      Deletes a secret you sent, before anyone opens it. Run it where you ran burnpass share.

Open a secret someone sent you
  burnpass reveal <link> [--save-to PATH [--as NAME] | --print] [--passphrase-env NAME]

Ask someone for a secret
  burnpass request "<what you need>" [--name "Your name"] [--expires 1h|1d|3d|7d]
      Prints a link to send them, and an ID.
  burnpass reveal <ID or reply link> [--save-to PATH [--as NAME] | --print]
      Opens their answer. Run it where you ran burnpass request.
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

export const runBurnPass = async (args: string[], terminal: Terminal): Promise<number> => {
    const [commandName = 'help', ...commandArgs] = args;

    try {
        await runCommand(commandName, commandArgs, terminal);
        return 0;
    } catch (error) {
        terminal.writeNotice(describeFailure(error));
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
        throw new CommandError(
            options.passphrase ? SHARE_PASSPHRASE_TAKES_NO_ARGUMENTS_MESSAGE : SHARE_TAKES_NO_ARGUMENTS_MESSAGE,
        );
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
    terminal.writeNotice(describeSecretShared(shared.expiresIn));
    terminal.writeNotice(describeHowToDestroy(shared.secretId));
};

const runDestroy: Command = async (args, terminal) => {
    const { positionals } = parseArgs({ args: moveDashedIdsAfterTheOptions(args, {}), allowPositionals: true });

    await destroySecret(readSingleArgument(positionals, 'destroy'), createCli(terminal));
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
    terminal.writeNotice(describeSecretRequested(requested.expiresIn));
    terminal.writeNotice(describeHowToOpenReply(requested.secretRequestId));
};

const runReveal: Command = async (args, terminal) => {
    const { values: options, positionals } = parseOptions(args, REVEAL_OPTIONS, { hasDashedIds: true });
    const text = readSingleArgument(positionals, 'reveal');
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
                throw new CommandError(PASSPHRASE_ENV_NEEDS_SHARE_LINK_MESSAGE);
            }

            return revealReply(pasted, destination, cli);
        default:
            throw createLinkError(pasted, cli.origin, 'reveal');
    }
};

const runCancel: Command = async (args, terminal) => {
    const { positionals } = parseArgs({ args: moveDashedIdsAfterTheOptions(args, {}), allowPositionals: true });

    await cancelSecretRequest(readSingleArgument(positionals, 'cancel'), createCli(terminal));
    terminal.writeNotice(SECRET_REQUEST_CANCELLED_MESSAGE);
};

const runMcp: Command = async (args, terminal) => {
    const { values: options, positionals } = parseOptions(args, { folder: { type: 'string', multiple: true } });

    if (positionals.length > 0) {
        throw new CommandError(MCP_TAKES_NO_ARGUMENTS_MESSAGE);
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

const isAskingForHelp = (commandArgs: string[]): boolean => {
    const stopIndex = commandArgs.indexOf('--');
    const optionsAndWords = stopIndex === -1 ? commandArgs : commandArgs.slice(0, stopIndex);

    return optionsAndWords.some((arg) => HELP_OPTIONS.has(arg));
};

const runCommand = async (commandName: string, commandArgs: string[], terminal: Terminal): Promise<void> => {
    if (HELP_COMMANDS.has(commandName)) {
        return terminal.writeOutput(USAGE);
    }
    if (VERSION_COMMANDS.has(commandName)) {
        return terminal.writeOutput(packageJson.version);
    }

    const command = COMMAND_BY_NAME.get(commandName);
    if (!command) {
        throw new CommandError(describeUnknownCommand(commandName));
    }
    if (isAskingForHelp(commandArgs)) {
        return terminal.writeOutput(USAGE);
    }

    await command(commandArgs, terminal);
};
