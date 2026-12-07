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
import { CommandError, type Cli } from './cli.ts';
import { describeExpiry, type ExpiryOption } from './expiry.ts';
import { ensureDestinationIsReady, saveRevealedText, type RevealDestination } from './revealDestination.ts';
import type { SavedLinks } from './savedLinks.ts';

export interface RequestSecretOptions {
    label: string;
    requesterName: string;
    expiresIn: ExpiryOption;
}

export const requestSecret = async (
    { label, requesterName, expiresIn }: RequestSecretOptions,
    { origin, burnPass, savedLinks, terminal }: Cli,
): Promise<void> => {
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

    terminal.writeOutput(requestLinkUrl(origin, stored.id, { labelKey, publicKey }));
    terminal.writeNotice(
        `Send this request link to the person you're asking. It expires ${describeExpiry(expiresIn)}.`,
    );
    terminal.writeNotice(`When they reply, run: burnpass reveal ${stored.id} --save-to .env --as NAME`);
};

export const revealReply = async (
    replyLinkOrRequestId: string,
    destination: RevealDestination,
    { burnPass, savedLinks, terminal }: Cli,
): Promise<void> => {
    const { secretRequestId, keys } = await findReplyLink(replyLinkOrRequestId, savedLinks);
    await ensureDestinationIsReady(destination, terminal);

    const encryptedReply = await burnPass.revealReply(secretRequestId, keys.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError ? new CommandError(describeRevealFailure(error)) : error;
    });

    await saveRevealedText(await decryptReply(encryptedReply, keys.privateKey), destination, terminal);
    await savedLinks.secretRequests.forget(secretRequestId);
};

export const cancelSecretRequest = async (
    replyLinkOrRequestId: string,
    { burnPass, savedLinks, terminal }: Cli,
): Promise<void> => {
    const { secretRequestId, keys } = await findReplyLink(replyLinkOrRequestId, savedLinks);

    await burnPass.cancelSecretRequest(secretRequestId, keys.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError("That request is already gone, so there's nothing to cancel.")
            : error;
    });
    await savedLinks.secretRequests.forget(secretRequestId);

    terminal.writeNotice('Cancelled. The request link no longer works.');
};

const findReplyLink = async (replyLinkOrRequestId: string, savedLinks: SavedLinks): Promise<ReplyLink> => {
    const replyLinkAddress = URL.canParse(replyLinkOrRequestId)
        ? replyLinkOrRequestId
        : (await savedLinks.secretRequests.find(replyLinkOrRequestId))?.replyLink;

    if (!replyLinkAddress) {
        throw new CommandError('This computer has no reply link for that request. Pass the reply link instead.');
    }

    const replyLink = readReplyLink(replyLinkAddress);
    if (!replyLink) throw new CommandError("That isn't a BurnPass reply link.");

    return replyLink;
};

const describeRevealFailure = (error: ApiRequestError): string => {
    if (error.isAwaitingReply) return "There's no reply yet.";
    if (error.isGone) return 'That request is gone. Its reply was revealed, or it was cancelled or expired.';

    return error.message;
};
