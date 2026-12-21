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

import { ApiRequestError } from './burnPassClient.ts';
import { CommandError, type BurnPassConnection, type Cli } from './cli.ts';
import type { ExpiryOption } from './expiry.ts';
import {
    ensureDestinationIsReady,
    ensureFileDestinationIsReady,
    saveRevealedText,
    saveToFileDestination,
    type FileDestination,
    type RevealDestination,
} from './revealDestination.ts';
import type { SavedLinks } from './savedLinks.ts';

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
    const labelKey = createLabelKey();
    const labelEncryptionKey = await importLabelKey(labelKey);
    const { publicKey, privateKey } = await createRequestKeys();
    const stored = await burnPass.storeSecretRequest({
        encryptedLabel: await encrypt(label, labelEncryptionKey),
        encryptedRequesterName: requesterName ? await encrypt(requesterName, labelEncryptionKey) : null,
        expiresIn,
    });
    const replyLink = replyLinkUrl(origin, stored.id, { labelKey, privateKey, manageToken: stored.manageToken });

    await savedLinks.secretRequests.save(stored.id, { origin, replyLink, expiresAt: stored.expiresAt });

    return {
        requestLink: requestLinkUrl(origin, stored.id, { labelKey, publicKey }),
        secretRequestId: stored.id,
        expiresIn,
    };
};

export const revealReply = async (
    replyLinkOrRequestId: string,
    destination: RevealDestination,
    cli: Cli,
): Promise<void> => {
    const replyLink = await findReplyLink(replyLinkOrRequestId, cli.savedLinks, NOT_A_SHARE_OR_REPLY_LINK_MESSAGE);
    await ensureDestinationIsReady(destination, cli.terminal);

    await revealReplyAndSave(replyLink, cli, (reply) => saveRevealedText(reply, destination, cli));
};

export const saveReplyToFile = async (
    replyLinkOrRequestId: string,
    destination: FileDestination,
    connection: BurnPassConnection,
): Promise<void> => {
    const replyLink = await findReplyLink(replyLinkOrRequestId, connection.savedLinks, NOT_A_REPLY_LINK_MESSAGE);
    await ensureFileDestinationIsReady(destination);

    await revealReplyAndSave(replyLink, connection, (reply) =>
        saveToFileDestination(reply, destination, connection.unsavedTexts),
    );
};

export const cancelSecretRequest = async (
    replyLinkOrRequestId: string,
    { burnPass, savedLinks }: BurnPassConnection,
): Promise<void> => {
    const { secretRequestId, keys } = await findReplyLink(replyLinkOrRequestId, savedLinks, NOT_A_REPLY_LINK_MESSAGE);

    await burnPass.cancelSecretRequest(secretRequestId, keys.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError("That request is already gone, so there's nothing to cancel.")
            : error;
    });
    await savedLinks.secretRequests.forget(secretRequestId);
};

const revealReplyAndSave = async (
    { secretRequestId, keys }: ReplyLink,
    { burnPass, savedLinks }: BurnPassConnection,
    save: (reply: string) => Promise<void>,
): Promise<void> => {
    const encryptedReply = await burnPass.revealReply(secretRequestId, keys.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError ? new CommandError(describeRevealFailure(error)) : error;
    });
    const reply = await decryptReply(encryptedReply, keys.privateKey);

    await save(reply).finally(() => savedLinks.secretRequests.forget(secretRequestId).catch(() => undefined));
};

const NOT_A_REPLY_LINK_MESSAGE = "That isn't a BurnPass reply link.";
const NOT_A_SHARE_OR_REPLY_LINK_MESSAGE =
    "That isn't a BurnPass share link or reply link. Copy the whole link again and try once more.";

const findReplyLink = async (
    replyLinkOrRequestId: string,
    savedLinks: SavedLinks,
    notAReplyLinkMessage: string,
): Promise<ReplyLink> => {
    const replyLinkAddress = URL.canParse(replyLinkOrRequestId)
        ? replyLinkOrRequestId
        : (await savedLinks.secretRequests.find(replyLinkOrRequestId))?.replyLink;

    if (!replyLinkAddress) {
        throw new CommandError('This computer has no reply link for that request. Pass the reply link instead.');
    }

    const replyLink = readReplyLink(replyLinkAddress);
    if (!replyLink) {
        throw new CommandError(notAReplyLinkMessage);
    }

    return replyLink;
};

const describeRevealFailure = (error: ApiRequestError): string => {
    if (error.isAwaitingReply) return "There's no reply yet.";
    if (error.isGone) return 'That request is gone. Its reply was revealed, or it was cancelled or expired.';

    return error.message;
};
