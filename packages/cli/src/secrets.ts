import {
    createLinkKey,
    decrypt,
    deriveSecretKey,
    encrypt,
    InvalidLinkKeyError,
    shareLinkUrl,
    type ShareLink,
} from '@burnpass/crypto';

import { ApiRequestError, ConnectionClosedBeforeAnswerError, RevealAnswerLostError } from './burnPassClient.ts';
import { CommandError, type BurnPassConnection, type Cli } from './cli.ts';
import type { ExpiryOption } from './expiry.ts';
import { readPastedLink, refuseLink } from './pastedLinks.ts';
import { ensureDestinationIsReady, saveRevealedText, type RevealDestination } from './revealDestination.ts';
import { forgetSavedLinkIfPossible } from './savedLinks.ts';
import { readPassphraseToReveal, type PassphraseToRevealSource } from './secretInput.ts';

export const CHANGED_LINK_MESSAGE =
    'This link looks changed or incomplete. The secret is still safe. Ask the sender for the full link.';

export interface NewSharedSecret {
    secret: string;
    passphrase: string;
    expiresIn: ExpiryOption;
}

export interface SharedSecret {
    shareLink: string;
    secretId: string;
    expiresIn: ExpiryOption;
}

export const shareSecret = async (
    { secret, passphrase, expiresIn }: NewSharedSecret,
    { origin, burnPass, savedLinks }: BurnPassConnection,
): Promise<SharedSecret> => {
    await savedLinks.ensureCanBeUsed();
    const linkKey = createLinkKey();
    const { encryptionKey, passphraseProof, keyCheck } = await deriveSecretKey(linkKey, passphrase);
    const stored = await burnPass.storeSecret({
        encryptedSecret: await encrypt(secret, encryptionKey),
        passphraseProof,
        keyCheck,
        expiresIn,
    });

    await savedLinks.secrets
        .save(stored.id, { origin, manageToken: stored.manageToken, expiresAt: stored.expiresAt })
        .catch(async (error: unknown) => {
            await burnPass.destroySecret(stored.id, stored.manageToken).catch(() => undefined);
            throw error;
        });

    return { shareLink: shareLinkUrl(origin, { secretId: stored.id, linkKey }), secretId: stored.id, expiresIn };
};

export const revealSecret = async (
    { secretId, linkKey }: ShareLink,
    passphraseSource: PassphraseToRevealSource,
    destination: RevealDestination,
    { burnPass, savedLinks, terminal, unsavedTexts }: Cli,
): Promise<void> => {
    await ensureDestinationIsReady(destination, terminal);
    const found = await burnPass.findSecret(secretId).catch(rethrowAsRevealFailure);

    const passphrase = found.isPassphraseProtected ? await readPassphraseToReveal(passphraseSource, terminal) : '';
    const { encryptionKey, passphraseProof, keyCheck } = await deriveSecretKeyOrRefuseLink(linkKey, passphrase);
    const encryptedSecret = await burnPass
        .revealSecret(secretId, { passphraseProof, keyCheck })
        .catch(async (error: unknown) => {
            if (error instanceof RevealAnswerLostError) {
                await forgetSavedLinkIfPossible(() => savedLinks.secrets.forget(secretId));
                throw new CommandError(SECRET_CUT_OFF_MESSAGE);
            }
            if (error instanceof ConnectionClosedBeforeAnswerError) {
                throw new CommandError(describeSecretConnectionClosed(error.host));
            }

            return rethrowAsRevealFailure(error);
        });
    const secret = await decrypt(encryptedSecret, encryptionKey).catch(() => {
        throw new CommandError(
            "This link appears to have been changed. The secret couldn't be opened and has been deleted. Ask the sender for a new link.",
        );
    });

    await saveRevealedText({ kind: 'secret', text: secret }, destination, { terminal, unsavedTexts }).finally(() =>
        forgetSavedLinkIfPossible(() => savedLinks.secrets.forget(secretId)),
    );
};

const SECRET_CUT_OFF_MESSAGE =
    "The server's response was cut off before the full secret arrived. The secret has already been deleted from the server, so ask the sender for a new link.";

const describeSecretConnectionClosed = (host: string): string =>
    `The connection to ${host} closed before it answered, so the secret may already be deleted. Try again. If it's no longer available, ask the sender for a new link.`;

export const SECRET_DESTROYED_MESSAGE = 'Your secret is deleted and the link no longer works.';

export const destroySecret = async (
    shareLinkOrSecretId: string,
    { origin, burnPass, savedLinks }: BurnPassConnection,
): Promise<void> => {
    const secretId = readSecretId(shareLinkOrSecretId, origin);
    const saved = await savedLinks.secrets.find(secretId);

    if (!saved) {
        throw new CommandError(
            "This computer didn't share a secret with that ID, so it can't destroy it. Destroy it where it was shared, if it hasn't already been opened or expired.",
        );
    }

    await burnPass.destroySecret(secretId, saved.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError("That secret is already gone, so there's nothing to destroy.")
            : error;
    });
    await forgetSavedLinkIfPossible(() => savedLinks.secrets.forget(secretId));
};

const deriveSecretKeyOrRefuseLink = (linkKey: string, passphrase: string) =>
    deriveSecretKey(linkKey, passphrase).catch((error: unknown) => {
        throw error instanceof InvalidLinkKeyError ? new CommandError(CHANGED_LINK_MESSAGE) : error;
    });

const rethrowAsRevealFailure = (error: unknown): never => {
    throw error instanceof ApiRequestError && error.isGone
        ? new CommandError(
              "This secret is no longer available. It may have expired, been opened, deleted, or the link may be wrong. Ask the sender for a new link. If you didn't open it, ask them to change the password too.",
          )
        : error;
};

const readSecretId = (shareLinkOrSecretId: string, origin: string): string => {
    const pasted = readPastedLink(shareLinkOrSecretId, origin);

    switch (pasted.kind) {
        case 'shareLink':
            return pasted.shareLink.secretId;
        case 'id':
            return pasted.id;
        default:
            throw refuseLink(pasted, origin, 'destroy');
    }
};
