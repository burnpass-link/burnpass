import { readReplyLink, readRequestLink, readShareLink, type ReplyLink, type ShareLink } from '@burnpass/crypto';

import { CommandError } from './cli.ts';
import {
    NOT_A_LINK_MESSAGE_BY_COMMAND,
    NOTHING_GIVEN_MESSAGE_BY_COMMAND,
    refuseWith,
    WRONG_LINK_MESSAGE_BY_COMMAND,
} from './inputMessages.ts';

export type PastedLink =
    | { kind: 'shareLink'; shareLink: ShareLink }
    | { kind: 'requestLink' }
    | { kind: 'replyLink'; replyLink: ReplyLink }
    | { kind: 'incompleteReplyLink' }
    | { kind: 'unopenableLink' }
    | { kind: 'linkFromOtherSite' }
    | { kind: 'id'; id: string }
    | { kind: 'nothing' }
    | { kind: 'notALink' };

export type LinkCommand = 'reveal' | 'destroy' | 'cancel';

const ID_PATTERN = /^(?=.*[A-Za-z0-9])[A-Za-z0-9_-]+$/;
const WEB_ADDRESS_PATTERN = /^https?:\/\//i;
const REPLY_LINK_PATH_PATTERN = /^\/r\/[A-Za-z0-9_-]+\/reply$/;

const INCOMPLETE_LINK_MESSAGE =
    'This link looks changed or incomplete. Copy the whole link again from where you saved it.';
const REQUEST_LINK_MESSAGE =
    'That link is a request: someone is asking you for a secret. Open it in your browser to reply.';

export const readPastedLink = (pastedText: string, origin: string): PastedLink => {
    const text = pastedText.trim();

    if (text === '') {
        return { kind: 'nothing' };
    }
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
        case 'nothing':
            return refuseWith(NOTHING_GIVEN_MESSAGE_BY_COMMAND[command]);
        case 'notALink':
            return refuseWith(NOT_A_LINK_MESSAGE_BY_COMMAND[command]);
        case 'incompleteReplyLink':
            return command === 'destroy'
                ? refuseWith(WRONG_LINK_MESSAGE_BY_COMMAND.destroy)
                : new CommandError(INCOMPLETE_LINK_MESSAGE);
        case 'requestLink':
            return command === 'reveal'
                ? new CommandError(REQUEST_LINK_MESSAGE)
                : refuseWith(WRONG_LINK_MESSAGE_BY_COMMAND[command]);
        default:
            return refuseWith(WRONG_LINK_MESSAGE_BY_COMMAND[command]);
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
