import { readReplyLink, readRequestLink, readShareLink, type ReplyLink, type ShareLink } from '@burnpass/crypto';

import { CommandError } from './cli.ts';

export type PastedLink =
    | { kind: 'shareLink'; shareLink: ShareLink }
    | { kind: 'requestLink' }
    | { kind: 'replyLink'; replyLink: ReplyLink }
    | { kind: 'incompleteReplyLink' }
    | { kind: 'unopenableLink' }
    | { kind: 'linkFromOtherSite' }
    | { kind: 'id'; id: string }
    | { kind: 'notALink' };

export type LinkCommand = 'reveal' | 'destroy' | 'cancel';

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const WEB_ADDRESS_PATTERN = /^https?:\/\//i;
const REPLY_LINK_PATH_PATTERN = /^\/r\/[A-Za-z0-9_-]+\/reply$/;

const INCOMPLETE_LINK_MESSAGE =
    'This link looks changed or incomplete. Copy the whole link again from where you saved it.';
const REQUEST_LINK_MESSAGE =
    'That link is a request: someone is asking you for a secret. Open it in your browser to reply.';

const NOT_A_LINK_MESSAGE_BY_COMMAND: Record<LinkCommand, string> = {
    reveal: "That isn't a link. Paste the whole link you were sent, starting with https://",
    destroy: "That isn't a link or an ID. Use the link burnpass share printed, or the ID it gave you.",
    cancel: "That isn't a link or an ID. Use the ID burnpass request gave you, or your reply link.",
};

const WRONG_LINK_MESSAGE_BY_COMMAND: Record<LinkCommand, string> = {
    reveal: "That link doesn't open a secret or a reply. Copy the whole link from the message you were sent.",
    destroy: "That link doesn't open a secret. Use the link burnpass share printed.",
    cancel: "That link isn't the one for your request. Use the ID burnpass request gave you, or your reply link.",
};

export const readPastedLink = (pastedText: string, origin: string): PastedLink => {
    const text = pastedText.trim();

    if (!WEB_ADDRESS_PATTERN.test(text)) {
        return ID_PATTERN.test(text) ? { kind: 'id', id: text } : { kind: 'notALink' };
    }
    if (!URL.canParse(text)) {
        return { kind: 'notALink' };
    }

    return new URL(text).host === new URL(origin).host ? readLinkOnThisServer(text) : { kind: 'linkFromOtherSite' };
};

export const refuseLink = (pasted: PastedLink, origin: string, command: LinkCommand): CommandError => {
    switch (pasted.kind) {
        case 'linkFromOtherSite':
            return new CommandError(`Invalid link. BurnPass links start with ${origin}/`);
        case 'notALink':
            return new CommandError(NOT_A_LINK_MESSAGE_BY_COMMAND[command]);
        case 'incompleteReplyLink':
            return new CommandError(
                command === 'destroy' ? WRONG_LINK_MESSAGE_BY_COMMAND.destroy : INCOMPLETE_LINK_MESSAGE,
            );
        case 'requestLink':
            return new CommandError(
                command === 'reveal' ? REQUEST_LINK_MESSAGE : WRONG_LINK_MESSAGE_BY_COMMAND[command],
            );
        default:
            return new CommandError(WRONG_LINK_MESSAGE_BY_COMMAND[command]);
    }
};

const readLinkOnThisServer = (address: string): PastedLink => {
    const shareLink = readShareLink(address);
    if (shareLink) {
        return { kind: 'shareLink', shareLink };
    }

    const replyLink = readReplyLink(address);
    if (replyLink) {
        return { kind: 'replyLink', replyLink };
    }
    if (readRequestLink(address)) {
        return { kind: 'requestLink' };
    }

    return REPLY_LINK_PATH_PATTERN.test(new URL(address).pathname)
        ? { kind: 'incompleteReplyLink' }
        : { kind: 'unopenableLink' };
};
