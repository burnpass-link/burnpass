import {
    createLabelKey,
    createRequestKeys,
    decryptReply,
    encrypt,
    importLabelKey,
    readReplyLink,
    replyLinkUrl,
    requestLinkUrl,
    type ReplyLink,
} from '@burnpass/crypto';

import { ApiRequestError, ConnectionClosedBeforeAnswerError, RevealAnswerLostError } from './burnPassClient.ts';
import { CommandError, createCommandError } from './commandError.ts';
import { type BurnPassConnection, type Cli } from './cli.ts';
import type { ExpiryOption } from './expiry.ts';
import { BLANK_LABEL_MESSAGE, describeNoRequestFound, type LinkCommand } from './inputMessages.ts';
import {
    describeCancelConnectionClosed,
    describeReplyConnectionClosed,
    NO_REPLY_YET_MESSAGE,
    REPLY_CUT_OFF_MESSAGE,
    REPLY_UNREADABLE_MESSAGE,
} from './outcomeMessages.ts';
import { readPastedLink, createLinkError, type PastedLink } from './pastedLinks.ts';
import {
    ensureDestinationIsReady,
    ensureFileDestinationIsReady,
    saveRevealedText,
    saveToFileDestination,
    type FileDestination,
    type RevealDestination,
    type RevealedText,
} from './revealDestination.ts';
import { forgetSavedLinkIfPossible, type SavedLinks } from './savedLinks.ts';

export interface NewSecretRequest {
    label: string;
    requesterName: string;
    expiresIn: ExpiryOption;
}

export interface SecretRequest {
    requestLink: string;
    secretRequestId: string;
    expiresIn: ExpiryOption;
}

export const requestSecret = async (
    { label, requesterName, expiresIn }: NewSecretRequest,
    { origin, burnPass, savedLinks }: BurnPassConnection,
): Promise<SecretRequest> => {
    if (label.trim() === '') {
        throw createCommandError(BLANK_LABEL_MESSAGE);
    }

    await savedLinks.ensureCanBeUsed();
    const labelKey = createLabelKey();
    const labelEncryptionKey = await importLabelKey(labelKey);
    const { publicKey, privateKey } = await createRequestKeys();
    const stored = await burnPass.storeSecretRequest({
        encryptedLabel: await encrypt(label, labelEncryptionKey),
        encryptedRequesterName: requesterName ? await encrypt(requesterName, labelEncryptionKey) : null,
        expiresIn,
    });
    const replyLink = replyLinkUrl(origin, stored.id, { labelKey, privateKey, manageToken: stored.manageToken });

    await savedLinks.secretRequests
        .save(stored.id, { origin, replyLink, expiresAt: stored.expiresAt })
        .catch(async (error: unknown) => {
            await burnPass.cancelSecretRequest(stored.id, stored.manageToken).catch(() => undefined);
            throw error;
        });

    return {
        requestLink: requestLinkUrl(origin, stored.id, { labelKey, publicKey }),
        secretRequestId: stored.id,
        expiresIn,
    };
};

type ReplySource = Extract<PastedLink, { kind: 'replyLink' | 'id' }>;

export const revealReply = async (
    replySource: ReplySource,
    destination: RevealDestination,
    cli: Cli,
): Promise<void> => {
    const replyLink = await findReplyLink(replySource, cli.savedLinks, cli.origin);
    await ensureDestinationIsReady(destination, cli.terminal);

    await revealReplyAndSave(replyLink, cli, (reply) => saveRevealedText(reply, destination, cli));
};

export const saveReplyToFile = async (
    replyLinkOrRequestId: string,
    destination: FileDestination,
    connection: BurnPassConnection,
): Promise<void> => {
    const replyLink = await findReplyLink(
        readReplySource(replyLinkOrRequestId, connection.origin, 'reveal'),
        connection.savedLinks,
        connection.origin,
    );
    await ensureFileDestinationIsReady(destination);

    await revealReplyAndSave(replyLink, connection, (reply) =>
        saveToFileDestination(reply, destination, connection.unsavedTexts),
    );
};

export const cancelSecretRequest = async (
    replyLinkOrRequestId: string,
    { origin, burnPass, savedLinks }: BurnPassConnection,
): Promise<void> => {
    const { secretRequestId, keys } = await findReplyLink(
        readReplySource(replyLinkOrRequestId, origin, 'cancel'),
        savedLinks,
        origin,
    );

    await burnPass.cancelSecretRequest(secretRequestId, keys.manageToken).catch((error: unknown) => {
        if (error instanceof ConnectionClosedBeforeAnswerError) {
            throw createCommandError(describeCancelConnectionClosed(error.host, secretRequestId));
        }

        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError(describeNoRequestFound(secretRequestId))
            : error;
    });
    await forgetSavedLinkIfPossible(() => savedLinks.secretRequests.forget(secretRequestId));
};

const readReplySource = (replyLinkOrRequestId: string, origin: string, command: LinkCommand): ReplySource => {
    const pasted = readPastedLink(replyLinkOrRequestId, origin);

    switch (pasted.kind) {
        case 'replyLink':
        case 'id':
            return pasted;
        default:
            throw createLinkError(pasted, origin, command);
    }
};

const revealReplyAndSave = async (
    { secretRequestId, keys }: ReplyLink,
    { burnPass, savedLinks }: BurnPassConnection,
    save: (reply: RevealedText) => Promise<void>,
): Promise<void> => {
    const forgetRequest = () => forgetSavedLinkIfPossible(() => savedLinks.secretRequests.forget(secretRequestId));
    const encryptedReply = await burnPass
        .revealReply(secretRequestId, keys.manageToken)
        .catch(async (error: unknown) => {
            if (error instanceof RevealAnswerLostError) {
                await forgetRequest();
                throw createCommandError(REPLY_CUT_OFF_MESSAGE);
            }
            if (error instanceof ConnectionClosedBeforeAnswerError) {
                throw createCommandError(describeReplyConnectionClosed(error.host));
            }

            throw error instanceof ApiRequestError
                ? new CommandError(describeRevealFailure(error, secretRequestId))
                : error;
        });
    const reply = await decryptReply(encryptedReply, keys.privateKey).catch(async () => {
        await forgetRequest();
        throw createCommandError(REPLY_UNREADABLE_MESSAGE);
    });

    await save({ kind: 'reply', text: reply }).finally(forgetRequest);
};

const findReplyLink = async (replySource: ReplySource, savedLinks: SavedLinks, origin: string): Promise<ReplyLink> => {
    if (replySource.kind === 'replyLink') {
        return replySource.replyLink;
    }

    const saved = await savedLinks.secretRequests.find(replySource.id);
    const replyLink = saved?.origin === origin ? readReplyLink(saved.replyLink) : null;
    if (!replyLink) {
        throw new CommandError(describeNoRequestFound(replySource.id));
    }

    return replyLink;
};

const describeRevealFailure = (error: ApiRequestError, secretRequestId: string): string => {
    if (error.isAwaitingReply) {
        return NO_REPLY_YET_MESSAGE;
    }
    if (error.isGone) {
        return describeNoRequestFound(secretRequestId);
    }

    return error.message;
};
