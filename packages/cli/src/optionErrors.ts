import { describeFailure } from './cli.ts';

export const HELP_HINT = 'Run burnpass help to see the options.';

export const describeError = (error: unknown): string => {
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
