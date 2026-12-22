import { readReplyLink, readRequestLink, readShareLink, type ReplyLink, type ShareLink } from '@burnpass/crypto';

import { CommandError, refuseWith } from './commandError.ts';
import {
    describeNotAValidLinkOrId,
    describeNothingGiven,
    describeRequestLink,
    describeWrongLink,
    INCOMPLETE_LINK_MESSAGE,
    LINK_FROM_OTHER_SITE_MESSAGE,
    type LinkCommand,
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

const ID_PATTERN = /^(?=.*[A-Za-z0-9])[A-Za-z0-9_-]+$/;
const WEB_ADDRESS_PATTERN = /^https?:\/\//i;
const REPLY_LINK_PATH_PATTERN = /^\/r\/[A-Za-z0-9_-]+\/reply$/;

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
            return new CommandError(LINK_FROM_OTHER_SITE_MESSAGE(origin));
        case 'nothing':
            return refuseWith(describeNothingGiven(command));
        case 'notALink':
            return refuseWith(describeNotAValidLinkOrId(command));
        case 'incompleteReplyLink':
            return command === 'destroy'
                ? refuseWith(describeWrongLink(command))
                : new CommandError(INCOMPLETE_LINK_MESSAGE);
        case 'requestLink':
            return refuseWith(describeRequestLink(command));
        default:
            return refuseWith(describeWrongLink(command));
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
