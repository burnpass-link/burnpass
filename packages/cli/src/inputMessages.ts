import { CommandError } from './cli.ts';

export interface AudienceMessage {
    cli: string;
    mcp: string;
}

export const refuseWith = ({ cli, mcp }: AudienceMessage): CommandError => new CommandError(cli, mcp);

export const EMPTY_KEY_MESSAGE =
    'The key is empty. Give the name of an entry in the .env file, or leave it out to use the whole file.';

export const EMPTY_PATH_MESSAGE = 'The path is empty. Give the file to use.';

export const describeEmptyPassphraseVariable = (name: string): string =>
    `The environment variable ${name} is set but empty. Put the passphrase in it and run the command again.`;

export const describeKeyMissingFromEnvFile = (path: string, key: string): AudienceMessage => ({
    cli: `${path} has no ${key} entry. Check the name you gave to --key.`,
    mcp: `${path} has no ${key} entry. Check the key name.`,
});

export const BLANK_LABEL_MESSAGE: AudienceMessage = {
    cli: `Say what you're asking for, like: burnpass request "Stripe API key"`,
    mcp: `Say what you're asking for, like "Stripe API key".`,
};

export const NO_REQUEST_WITH_THAT_ID_MESSAGE =
    'No request with that ID is saved on this computer. It may already be opened or cancelled, or it was made on another computer.';

export const NO_SECRET_WITH_THAT_ID_MESSAGE =
    'No secret with that ID is saved on this computer. It may already be opened, destroyed or expired, or it was shared from another computer.';

export const OUTSIDE_ALLOWED_FOLDERS_MESSAGE = (requestedPath: string, folders: string[]): string =>
    `${requestedPath} is outside the folders BurnPass is allowed to use (${folders.join(', ')}). Ask the person to allow another folder when they start BurnPass.`;

export const NOTHING_GIVEN_MESSAGE_BY_COMMAND: Record<'reveal' | 'destroy' | 'cancel', AudienceMessage> = {
    reveal: {
        cli: 'Add the link you were sent, like: burnpass reveal LINK',
        mcp: 'Add the secret request id that request_secret returned.',
    },
    destroy: {
        cli: 'Add the link burnpass share printed, or the ID it gave you.',
        mcp: 'Add the secret id or share link that share_secret returned.',
    },
    cancel: {
        cli: 'Add the ID burnpass request gave you.',
        mcp: 'Add the secret request id that request_secret returned.',
    },
};

export const NOT_A_LINK_MESSAGE_BY_COMMAND: Record<'reveal' | 'destroy' | 'cancel', AudienceMessage> = {
    reveal: {
        cli: "That isn't a link. Paste the whole link you were sent, starting with https://",
        mcp: "That isn't a link. Paste the whole link you were sent, starting with https://",
    },
    destroy: {
        cli: "That isn't a link or an ID. Use the link burnpass share printed, or the ID it gave you.",
        mcp: "That isn't a link or an ID. Use the secret id or share link that share_secret returned.",
    },
    cancel: {
        cli: "That isn't a link or an ID. Use the ID burnpass request gave you, or your reply link.",
        mcp: "That isn't a link or an ID. Use the secret request id that request_secret returned.",
    },
};

export const WRONG_LINK_MESSAGE_BY_COMMAND: Record<'reveal' | 'destroy' | 'cancel', AudienceMessage> = {
    reveal: {
        cli: "That link doesn't open a secret or a reply. Copy the whole link from the message you were sent.",
        mcp: "That link doesn't open a secret or a reply. Copy the whole link from the message you were sent.",
    },
    destroy: {
        cli: "That link doesn't open a secret. Use the link burnpass share printed.",
        mcp: "That link doesn't open a secret. Use the secret id or share link that share_secret returned.",
    },
    cancel: {
        cli: "That link isn't the one for your request. Use the ID burnpass request gave you, or your reply link.",
        mcp: "That link isn't the one for your request. Use the secret request id that request_secret returned.",
    },
};
