import type { AudienceMessage } from './commandError.ts';
import { describeExpiry, type ExpiryOption } from './expiry.ts';

export const SECRET_DESTROYED_MESSAGE = 'Your secret is deleted and the link no longer works.';
export const SECRET_REQUEST_CANCELLED_MESSAGE = 'Your request is cancelled and the link no longer works.';
export const NO_REPLY_YET_MESSAGE = 'No reply yet. Try again later.';

export const describeSecretShared = (expiresIn: ExpiryOption): string =>
    `The link opens once and expires ${describeExpiry(expiresIn)}.`;
export const describeHowToDestroy = (secretId: string): string =>
    `To destroy the secret before then, run: burnpass destroy ${secretId}`;
export const describeSecretSharedForMcp = (shareLink: string, expiresIn: ExpiryOption, secretId: string): string =>
    [
        `Share link: ${shareLink}`,
        `It opens once and expires ${describeExpiry(expiresIn)}. Anyone with the link can open it, so send it only to the person who needs it.`,
        `To destroy it before then, use destroy_secret with secret_id ${secretId}.`,
    ].join('\n');

export const describeSecretRequested = (expiresIn: ExpiryOption): string =>
    `The link expires ${describeExpiry(expiresIn)}.`;
export const describeHowToOpenReply = (secretRequestId: string): string =>
    `When they've replied, open it with: burnpass reveal ${secretRequestId}`;
export const describeSecretRequestedForMcp = (
    requestLink: string,
    expiresIn: ExpiryOption,
    secretRequestId: string,
): string =>
    [
        `Request link: ${requestLink}`,
        `Send it to the person you're asking. It expires ${describeExpiry(expiresIn)}.`,
        `When they reply, use save_reply_to_file with secret_request_id ${secretRequestId}.`,
    ].join('\n');

export const CHANGED_LINK_MESSAGE =
    'This link looks changed or incomplete. The secret is still safe. Ask the sender for the full link.';
export const SECRET_GONE_MESSAGE =
    "This secret is no longer available. It may have expired, been opened, deleted, or the link may be wrong. Ask the sender for a new link. If you didn't open it, ask them to change the password too.";
export const SECRET_UNREADABLE_MESSAGE =
    "This link appears to have been changed. The secret couldn't be opened and has been deleted. Ask the sender for a new link.";
export const SECRET_CUT_OFF_MESSAGE =
    "The server's response was cut off before the full secret arrived. The secret has already been deleted from the server, so ask the sender for a new link.";
export const describeSecretConnectionClosed = (host: string): string =>
    `The connection to ${host} closed before the secret arrived, so it may already be deleted. Try again. If it's gone, ask the sender for a new link.`;
export const describeDestroyConnectionClosed = (host: string, secretId: string): AudienceMessage => ({
    cli: `The connection to ${host} closed before the server answered. Secret ${secretId} may already be deleted. Run burnpass destroy ${secretId} again to check. If it's already gone, this attempt may have deleted it.`,
    mcp: `The connection to ${host} closed before the server answered. Secret ${secretId} may already be deleted. Call destroy_secret again to check. If it's already gone, this attempt may have deleted it.`,
});
export const describeCancelConnectionClosed = (host: string, secretRequestId: string): AudienceMessage => ({
    cli: `The connection to ${host} closed before the server answered. Request ${secretRequestId} may already be cancelled. Run burnpass cancel ${secretRequestId} again to check. If no request is found, this attempt may have cancelled it.`,
    mcp: `The connection to ${host} closed before the server answered. Request ${secretRequestId} may already be cancelled. Call cancel_secret_request again to check. If no request is found, this attempt may have cancelled it.`,
});
export const describeSecretAlreadyGone = (secretId: string): string =>
    `Secret ${secretId} is already gone. It may have been opened or expired.`;

export const REPLY_CUT_OFF_MESSAGE: AudienceMessage = {
    cli: "The server's response was cut off before the full reply arrived. The reply has already been deleted from the server, so create a new request.",
    mcp: "The server's response was cut off before the full reply arrived. The reply has already been deleted from the server, so make a new request with request_secret.",
};
export const describeReplyConnectionClosed = (host: string): AudienceMessage => ({
    cli: `The connection to ${host} closed before the reply arrived, so it may already be deleted. Try again. If it's gone, create a new request and ask them to reply again.`,
    mcp: `The connection to ${host} closed before the reply arrived, so it may already be deleted. Call save_reply_to_file again. If it says no request was found, make a new request with request_secret and ask the person to reply again.`,
});
export const REPLY_UNREADABLE_MESSAGE: AudienceMessage = {
    cli: "The reply couldn't be opened and has been deleted. Create a new request and ask them to reply again.",
    mcp: "The reply couldn't be opened and has been deleted. Make a new request with request_secret and ask the person to reply again.",
};

export const describeCopiedToClipboard = (clearSeconds: number): string =>
    `Copied the secret to your clipboard. It will clear in ${clearSeconds} seconds.`;
export const describeSavedToFile = (path: string, key: string | null): string =>
    key === null ? `Saved the secret to ${path}.` : `Saved the secret to ${path} as ${key}.`;

export const describeClipboardFailure = (keptPath: string): string =>
    `Couldn't copy the secret to your clipboard. It's been saved to ${keptPath} instead. Copy the secret and delete the file.`;
export const describeFileSaveFailure = (path: string, keptPath: string): AudienceMessage => ({
    cli: `Couldn't save the secret to ${path}. It's been saved to ${keptPath} instead. Copy the secret and delete the file.`,
    mcp: `Couldn't save the secret to ${path}. It's been saved to ${keptPath} instead. Don't open ${keptPath}. Tell the person to copy the secret from it and delete it.`,
});
export const describeIncompleteFileSaveFailure = (path: string, keptPath: string): AudienceMessage => ({
    cli: `Couldn't save the secret to ${path}, and the file may be incomplete. It's been saved to ${keptPath} instead. Copy the secret and delete ${keptPath}.`,
    mcp: `Couldn't save the secret to ${path}, and ${path} may be incomplete. It's been saved to ${keptPath} instead. Don't open ${keptPath}. Tell the person to copy the secret from it, delete it, and check ${path}.`,
});

export const LOST_SECRET_MESSAGE = "The secret was opened but couldn't be saved. Ask the sender for a new link.";
export const LOST_REPLY_MESSAGE: AudienceMessage = {
    cli: "The reply was opened but couldn't be saved. Create a new request and ask them to reply again.",
    mcp: "The reply was opened but couldn't be saved. Make a new request with request_secret and ask the person to reply again.",
};
export const describeLostSecretWithIncompleteFile = (path: string): string =>
    `The secret was opened but couldn't be saved, and ${path} may be incomplete. Ask the sender for a new link.`;
export const describeLostReplyWithIncompleteFile = (path: string): AudienceMessage => ({
    cli: `The reply was opened but couldn't be saved, and ${path} may be incomplete. Create a new request and ask them to reply again.`,
    mcp: `The reply was opened but couldn't be saved, and ${path} may be incomplete. Make a new request with request_secret and ask the person to reply again.`,
});
