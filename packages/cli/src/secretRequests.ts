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
import { CommandError, type BurnPassConnection, type Cli } from './cli.ts';
import type { ExpiryOption } from './expiry.ts';
import { readPastedLink, refuseLink, type LinkCommand, type PastedLink } from './pastedLinks.ts';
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

export const SECRET_REQUEST_CANCELLED_MESSAGE = 'Cancelled the request. Nobody can reply to the link now.';

type ReplySource = Extract<PastedLink, { kind: 'replyLink' | 'id' }>;

const REPLY_CUT_OFF_MESSAGE =
    "The server's response was cut off before the full reply arrived. The reply has already been deleted from the server, so create a new request.";
const describeReplyConnectionClosed = (host: string): string =>
    `The connection to ${host} closed before it answered, so the reply may already be deleted. Try again. If it's no longer available, create a new request.`;
const NO_REQUEST_TO_OPEN_MESSAGE =
    "This computer didn't make a request with that ID. Run this on the computer that ran burnpass request, or use the link you were sent.";
const NO_REQUEST_TO_CANCEL_MESSAGE =
    "This computer didn't make a request with that ID, so it can't cancel it. Cancel it where it was made, if it hasn't expired.";

export const revealReply = async (
    replySource: ReplySource,
    destination: RevealDestination,
    cli: Cli,
): Promise<void> => {
    const replyLink = await findReplyLink(replySource, cli.savedLinks, NO_REQUEST_TO_OPEN_MESSAGE);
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
        NO_REQUEST_TO_OPEN_MESSAGE,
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
        NO_REQUEST_TO_CANCEL_MESSAGE,
    );

    await burnPass.cancelSecretRequest(secretRequestId, keys.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError("There's nothing to cancel. That request is already gone, or the link is wrong.")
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
            throw refuseLink(pasted, origin, command);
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
                throw new CommandError(REPLY_CUT_OFF_MESSAGE);
            }
            if (error instanceof ConnectionClosedBeforeAnswerError) {
                throw new CommandError(describeReplyConnectionClosed(error.host));
            }

            throw error instanceof ApiRequestError ? new CommandError(describeRevealFailure(error)) : error;
        });
    const reply = await decryptReply(encryptedReply, keys.privateKey).catch(async () => {
        await forgetRequest();
        throw new CommandError(
            "This link appears to have been changed. The reply couldn't be opened and has been deleted. Create a new request and ask them to reply again.",
        );
    });

    await save({ kind: 'reply', text: reply }).finally(forgetRequest);
};

const findReplyLink = async (
    replySource: ReplySource,
    savedLinks: SavedLinks,
    noRequestMessage: string,
): Promise<ReplyLink> => {
    if (replySource.kind === 'replyLink') {
        return replySource.replyLink;
    }

    const savedReplyLink = (await savedLinks.secretRequests.find(replySource.id))?.replyLink;
    const replyLink = savedReplyLink ? readReplyLink(savedReplyLink) : null;
    if (!replyLink) {
        throw new CommandError(noRequestMessage);
    }

    return replyLink;
};

const describeRevealFailure = (error: ApiRequestError): string => {
    if (error.isAwaitingReply) {
        return 'No reply yet. Try again later.';
    }
    if (error.isGone) {
        return 'This request is no longer available. It may have expired, been opened, cancelled, or the link may be wrong. Create a new request.';
    }

    return error.message;
};
