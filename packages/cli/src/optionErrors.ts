import { ApiRequestError } from './burnPassClient.ts';
import { CommandError } from './commandError.ts';
import { SavedLinksFileError } from './savedLinks.ts';
import { describeUnexpectedError } from './serverMessages.ts';

export const HELP_HINT = 'Run burnpass help to see the options.';

export const describeUnknownCommand = (name: string): string =>
    `Unknown command: ${name}. Run burnpass help to see the commands.`;
export const describeUnknownOption = (name: string): string => `Unknown option: ${name}. ${HELP_HINT}`;
export const describeMissingOptionValue = (name: string): string => `--${name} needs a value.`;
export const describeEmptyOption = (name: string): string => `--${name} is empty.`;
export const describeOptionTakingNoValue = (name: string): string => `${name} doesn't take a value.`;
export const describeDashedOptionValue = (name: string, typed: string): string =>
    `--${name} can't take ${typed} as a separate value. Use --${name}=${typed}.`;
export const describeOptionsTogether = (first: string, second: string): string =>
    `${first} and ${second} can't be used together.`;
export const describeOptionNeeding = (option: string, needed: string): string => `${option} only works with ${needed}.`;
export const SHARE_TAKES_NO_ARGUMENTS_MESSAGE = 'share takes no arguments. Pipe the secret in, or use --env or --file.';
export const SHARE_PASSPHRASE_TAKES_NO_ARGUMENTS_MESSAGE =
    'share takes no arguments. --passphrase asks for the passphrase; use --passphrase-env NAME to read it from an environment variable.';
export const MCP_TAKES_NO_ARGUMENTS_MESSAGE = 'mcp takes no arguments. Use --folder PATH to allow a folder.';

export const describeFailure = (error: unknown): string => {
    if (isArgumentError(error)) {
        return describeArgumentError(error);
    }
    if (isErrorWithOwnMessage(error)) {
        return error.message;
    }

    return describeUnexpectedError(error instanceof Error ? error.message : String(error));
};

const isErrorWithOwnMessage = (error: unknown): error is Error => {
    return error instanceof CommandError || error instanceof ApiRequestError || error instanceof SavedLinksFileError;
};

const describeArgumentError = (error: ArgumentError): string => {
    const optionName = /'(--?[\w-]+)/.exec(error.message)?.[1];

    if (!optionName) {
        return `${error.message}\n${HELP_HINT}`;
    }
    if (isUnknownOption(error)) {
        return describeUnknownOption(optionName);
    }
    if (isOptionGivenAValueItDoesNotTake(error)) {
        return describeOptionTakingNoValue(optionName);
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
