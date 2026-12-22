import type { AudienceMessage } from './commandError.ts';

export const INCOMPLETE_RESPONSE_MESSAGE = "The server's response was incomplete. Try again in a minute.";
export const TOO_MANY_REQUESTS_MESSAGE = 'Too many requests. Try again in a minute.';

export const describeUnreachableServer = (host: string): AudienceMessage => ({
    cli: `Couldn't reach ${host}. Check your internet connection.`,
    mcp: `Couldn't reach ${host}. Try again later.`,
});

export const describeServerProblem = (status: number): string =>
    `The server returned HTTP ${status}. Try again in a minute.`;

export const describeUnexpectedStatus = (status: number): string => `The server returned HTTP ${status}.`;

const LONG_UNBROKEN_TEXT_PATTERN = /[A-Za-z0-9_-]{30,}/g;
const LINK_FRAGMENT_PATTERN = /#\S*/g;
const MAX_UNEXPECTED_ERROR_CHARACTERS = 200;

export const describeUnexpectedError = (errorMessage: string): string => {
    const [firstLine = ''] = errorMessage.split('\n');
    const withoutSecrets = firstLine.replace(LINK_FRAGMENT_PATTERN, '').replace(LONG_UNBROKEN_TEXT_PATTERN, '…');

    return `Unexpected error: ${withoutSecrets.slice(0, MAX_UNEXPECTED_ERROR_CHARACTERS)}`;
};
