import { parseArgs } from 'node:util';

import packageJson from '../package.json' with { type: 'json' };
import { CommandError, createCli, describeFailure } from './cli.ts';
import { CLIPBOARD_CLEAR_DELAY_SECONDS } from './clipboard.ts';
import { describeExpiry, readExpiry } from './expiry.ts';
import { readShareLink } from '@burnpass/crypto';

import { readFileDestination, type RevealDestination } from './revealDestination.ts';
import { cancelSecretRequest, requestSecret, revealReply } from './secretRequests.ts';
import { destroySecret, revealSecret, shareSecret } from './secrets.ts';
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

const USAGE = `Share passwords through burnpass.link one-time links. Everything is encrypted on this computer.

Usage:
  burnpass share [--env NAME | --file PATH [--key NAME]] [--expires 1h|1d|3d|7d] [--passphrase | --passphrase-env NAME]
  burnpass reveal <share link> [--save-to PATH [--as NAME] | --print] [--passphrase-env NAME]
  burnpass destroy <share link or secret id>
  burnpass request <label> [--name "Your name"] [--expires 1h|1d|3d|7d]
  burnpass reveal <reply link or request id> [--save-to PATH [--as NAME] | --print]
  burnpass cancel <reply link or request id>
  burnpass mcp [--folder PATH]...

Examples:
  burnpass share < password.txt
  burnpass share --file .env --key DB_PASSWORD --expires 1h
  burnpass request "Stripe API key" --name "Sam from Northwind"
  burnpass reveal 3f9c2a --save-to .env --as STRIPE_API_KEY
  burnpass reveal https://burnpass.link/s/abc123#key --save-to .env --as DB_PASSWORD

With no --env or --file, share reads the secret from stdin, or asks for it in the terminal.
With no --save-to, reveal copies to your clipboard and clears it after ${CLIPBOARD_CLEAR_DELAY_SECONDS} seconds. Add --print to print it.
burnpass mcp runs a local MCP server for AI tools. It only reads and writes files inside --folder, which defaults to the current folder.
Set BURNPASS_ORIGIN to use another BurnPass server.`;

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
    const { values: options } = parseArgs({
        args,
        options: {
            env: { type: 'string' },
            file: { type: 'string' },
            key: { type: 'string' },
            expires: { type: 'string' },
            passphrase: { type: 'boolean' },
            'passphrase-env': { type: 'string' },
        },
    });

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
    terminal.writeNotice(`This link works once and expires ${describeExpiry(shared.expiresIn)}.`);
    terminal.writeNotice(`To destroy it before then, run: burnpass destroy ${shared.secretId}`);
};

const runDestroy: Command = async (args, terminal) => {
    const { positionals } = parseArgs({ args, allowPositionals: true });

    await destroySecret(readSingleArgument(positionals, 'a share link or secret id'), createCli(terminal));
    terminal.writeNotice('Destroyed. The link no longer opens.');
};

const runRequest: Command = async (args, terminal) => {
    const { values: options, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { name: { type: 'string' }, expires: { type: 'string' } },
    });

    const requested = await requestSecret(
        {
            label: readSingleArgument(positionals, 'a label saying what you are asking for'),
            requesterName: options.name ?? '',
            expiresIn: readExpiry(options.expires),
        },
        createCli(terminal),
    );

    terminal.writeOutput(requested.requestLink);
    terminal.writeNotice(
        `Send this request link to the person you're asking. It expires ${describeExpiry(requested.expiresIn)}.`,
    );
    terminal.writeNotice(`When they reply, run: burnpass reveal ${requested.secretRequestId} --save-to .env --as NAME`);
};

const runReveal: Command = async (args, terminal) => {
    const { values: options, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            'save-to': { type: 'string' },
            as: { type: 'string' },
            print: { type: 'boolean' },
            'passphrase-env': { type: 'string' },
        },
    });
    const link = readSingleArgument(positionals, 'a share link, reply link or request id');
    const shareLink = URL.canParse(link) ? readShareLink(link) : null;
    const destination = readRevealDestination(options);
    const passphraseEnv = options['passphrase-env'];

    if (shareLink) {
        return revealSecret(shareLink, readPassphraseToRevealSource(passphraseEnv), destination, createCli(terminal));
    }
    if (passphraseEnv) throw new CommandError('--passphrase-env is for share links. Replies need no passphrase.');

    await revealReply(link, destination, createCli(terminal));
};

const runCancel: Command = async (args, terminal) => {
    const { positionals } = parseArgs({ args, allowPositionals: true });

    await cancelSecretRequest(readSingleArgument(positionals, 'a reply link or request id'), createCli(terminal));
    terminal.writeNotice('Cancelled. The request link no longer works.');
};

const runMcp: Command = async (args, terminal) => {
    const { values: options } = parseArgs({ args, options: { folder: { type: 'string', multiple: true } } });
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
    if (HELP_COMMANDS.has(commandName)) return terminal.writeOutput(USAGE);
    if (VERSION_COMMANDS.has(commandName)) return terminal.writeOutput(packageJson.version);

    const command = COMMAND_BY_NAME.get(commandName);
    if (!command) throw new CommandError(`There's no "${commandName}" command. Run burnpass help to see them.`);

    await command(commandArgs, terminal);
};

const readSingleArgument = (positionals: string[], description: string): string => {
    if (positionals.length !== 1) throw new CommandError(`Pass ${description}.`);

    return positionals[0];
};

const readSecretSource = (options: { env?: string; file?: string; key?: string }): SecretSource => {
    if (options.env && options.file) throw new CommandError('Pick one of --env or --file.');
    if (options.key && !options.file) throw new CommandError('--key reads from a .env file, so add --file PATH.');
    if (options.env) return { kind: 'env', name: options.env };
    if (options.file && options.key) return { kind: 'envFile', path: options.file, key: options.key };
    if (options.file) return { kind: 'file', path: options.file };

    return { kind: 'terminal' };
};

const readPassphraseSource = (options: { passphrase?: boolean; 'passphrase-env'?: string }): PassphraseSource => {
    const passphraseEnv = options['passphrase-env'];

    if (options.passphrase && passphraseEnv) throw new CommandError('Pick one of --passphrase or --passphrase-env.');
    if (passphraseEnv) return { kind: 'env', name: passphraseEnv };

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
    if (shouldPrint && saveTo) throw new CommandError('Pick one of --save-to or --print.');
    if (key && !saveTo) throw new CommandError('--as names the key in a .env file, so add --save-to PATH.');
    if (saveTo) return readFileDestination(saveTo, key);

    return shouldPrint ? { kind: 'terminal' } : { kind: 'clipboard' };
};

const describeError = (error: unknown): string => {
    if (isArgumentError(error)) return `${error.message}\nRun burnpass help to see the options.`;

    return describeFailure(error);
};

const isArgumentError = (error: unknown): error is Error => {
    return error instanceof Error && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS');
};
