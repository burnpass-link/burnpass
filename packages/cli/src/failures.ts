import { ApiRequestError } from './burnPassClient.ts';
import { CommandError } from './commandError.ts';
import { describeArgumentError, isArgumentError } from './optionErrors.ts';
import { SavedLinksFileError } from './savedLinks.ts';
import { describeUnexpectedError } from './serverMessages.ts';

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
