import { join } from 'node:path';

import type { AudienceMessage } from './commandError.ts';

export type LinkCommand = 'reveal' | 'destroy' | 'cancel';

const MCP_INPUT_BY_COMMAND: Record<LinkCommand, string> = {
    destroy: 'secret_id',
    cancel: 'secret_request_id',
    reveal: 'secret_request_id',
};

const MCP_ID_SOURCE_BY_COMMAND: Record<LinkCommand, string> = {
    destroy: 'share_secret or share_secret_from_file',
    cancel: 'request_secret',
    reveal: 'request_secret',
};

export const EMPTY_SECRET_MESSAGE = 'The secret is empty.';
export const EMPTY_PASSPHRASE_MESSAGE = 'The passphrase is empty.';
export const PASSPHRASES_DIFFER_MESSAGE = "The passphrases don't match.";
export const EMPTY_PATH_MESSAGE = 'The path is empty.';
export const NO_CLIPBOARD_MESSAGE = 'No clipboard found. Add --save-to PATH or --print.';
export const PASSPHRASE_NEEDS_TERMINAL_MESSAGE =
    '--passphrase needs a terminal to ask in. Use --passphrase-env NAME instead.';
export const REVEAL_PASSPHRASE_NEEDS_TERMINAL_MESSAGE =
    "This secret needs a passphrase, but there's no terminal to ask in. Use --passphrase-env NAME.";
export const PASSPHRASE_ENV_NEEDS_SHARE_LINK_MESSAGE = '--passphrase-env only works with a share link.';
export const describeLinkFromOtherSite = (origin: string): string =>
    `Invalid link. BurnPass links start with ${origin}/`;
export const REQUEST_LINK_MESSAGE = 'That link is a request for a secret. Open it in a browser to reply.';
export const INCOMPLETE_LINK_MESSAGE =
    'This link looks changed or incomplete. Copy the whole link again from where you saved it.';

export const EMPTY_SHARE_KEY_MESSAGE: AudienceMessage = { cli: '--key is empty.', mcp: 'The key is empty.' };
export const EMPTY_SAVE_KEY_MESSAGE: AudienceMessage = { cli: '--as is empty.', mcp: 'The key is empty.' };
export const BLANK_LABEL_MESSAGE: AudienceMessage = {
    cli: `Say what you're asking for, like: burnpass request "Stripe API key"`,
    mcp: 'The label is empty.',
};
export const LABEL_NEEDS_QUOTES_MESSAGE = `Put what you're asking for in quotes, like: burnpass request "Stripe API key"`;

export const describeUnsetVariable = (name: string): string => `The environment variable ${name} isn't set.`;
export const describeEmptyVariable = (name: string): string => `The environment variable ${name} is empty.`;
export const describeKeyNotFound = (path: string, key: string): string => `No ${key} found in ${path}.`;
export const describeFileNotFound = (path: string): string => `No file found at ${path}.`;
export const describeUnreadableFile = (path: string): string => `Can't read ${path}.`;
export const describeInvalidEnvKey = (key: string): string =>
    `Not a valid .env key: ${key}. Use letters, digits and _, and don't start with a digit.`;
export const describeInvalidExpiry = (typed: string, options: readonly string[]): string =>
    `Not a valid expiry: ${typed}. Use ${options.slice(0, -1).join(', ')} or ${options.at(-1)}.`;

export const describeNoRequestFound = (id: string): string => `No request found for ${id}.`;
export const describeNoSecretFound = (id: string): string => `No secret found for ${id}.`;
export const describeTooManyArguments = (command: LinkCommand): string => `${command} takes one link or ID.`;

export const describeNothingGiven = (command: LinkCommand): AudienceMessage => ({
    cli: `${command} needs a link or ID.`,
    mcp: `${MCP_INPUT_BY_COMMAND[command]} is empty.`,
});

export const describeNotAValidLinkOrId = (command: LinkCommand): AudienceMessage => {
    const input = MCP_INPUT_BY_COMMAND[command];

    return {
        cli: 'Not a valid link or ID.',
        mcp: `Not a valid ${input}. Use the ${input} that ${MCP_ID_SOURCE_BY_COMMAND[command]} returned.`,
    };
};

const WRONG_LINK_CLI_BY_COMMAND: Record<LinkCommand, string> = {
    reveal: "That link doesn't open a secret or a reply.",
    destroy: "That link doesn't open a secret.",
    cancel: "That link isn't a reply link.",
};

export const describeWrongLink = (command: LinkCommand): AudienceMessage => ({
    cli: WRONG_LINK_CLI_BY_COMMAND[command],
    mcp: describeNotAValidLinkOrId(command).mcp,
});

export const describeRequestLink = (command: LinkCommand): AudienceMessage => ({
    cli: command === 'reveal' ? REQUEST_LINK_MESSAGE : WRONG_LINK_CLI_BY_COMMAND[command],
    mcp: describeNotAValidLinkOrId(command).mcp,
});

export const describeExistingFile = (path: string): AudienceMessage => ({
    cli: `${path} already exists. Use a different file name, or add --as NAME to save the secret as an entry in it.`,
    mcp: `${path} already exists. Use a different path, or set key to save the secret as an entry in it.`,
});

export const describeMissingFolder = (folder: string): string =>
    `The folder ${folder} doesn't exist. Create or choose a different path.`;
export const describeMissingFolderForPath = (path: string): string =>
    `The folder for ${path} doesn't exist. Create or choose a different path.`;
export const describeTooLongPath = (path: string): string => `Not a valid file name: ${path} is too long.`;
export const describePathWithForbiddenCharacter = (path: string): string =>
    `Not a valid file name: ${path} has a character that isn't allowed.`;
export const describeFileInsteadOfFolder = (path: string): string => `Not a valid folder: ${path} is a file.`;
export const describeLockedFolder = (folder: string): string =>
    `Can't write to the folder ${folder}. Check the folder's permissions and try again.`;
export const describeFolderInsteadOfFile = (path: string, exampleName: string): string =>
    `Not a valid file name: ${path} is a folder. Try ${join(path, exampleName)}`;
export const describeLockedEnvFile = (path: string): string =>
    `Can't read and write ${path}. Check the file's permissions and try again.`;

export const describeOutsideAllowedFolders = (requestedPath: string, folders: string[]): string =>
    `${requestedPath} is outside the folders BurnPass is allowed to use (${folders.join(', ')}). Ask the person to allow another folder when they start BurnPass.`;
export const describeTooBroadFolder = (folder: string): string =>
    `${folder} is too broad: BurnPass could read every file under it. Choose a project folder.`;

export const describeInvalidOrigin = (origin: string): string => `BURNPASS_ORIGIN isn't a valid web address: ${origin}`;
