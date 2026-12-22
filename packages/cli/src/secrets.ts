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
import { CommandError, createCommandError } from './commandError.ts';
import { type BurnPassConnection, type Cli } from './cli.ts';
import type { ExpiryOption } from './expiry.ts';
import { describeNoSecretFound } from './inputMessages.ts';
import {
    CHANGED_LINK_MESSAGE,
    describeDestroyConnectionClosed,
    describeSecretAlreadyGone,
    describeSecretConnectionClosed,
    SECRET_CUT_OFF_MESSAGE,
    SECRET_GONE_MESSAGE,
    SECRET_UNREADABLE_MESSAGE,
} from './outcomeMessages.ts';
import { readPastedLink, createLinkError } from './pastedLinks.ts';
import { ensureDestinationIsReady, saveRevealedText, type RevealDestination } from './revealDestination.ts';
import { forgetSavedLinkIfPossible } from './savedLinks.ts';
import { readPassphraseToReveal, rejectEmptySecret, type PassphraseToRevealSource } from './secretInput.ts';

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
    rejectEmptySecret(secret);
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
        throw new CommandError(SECRET_UNREADABLE_MESSAGE);
    });

    await saveRevealedText({ kind: 'secret', text: secret }, destination, { terminal, unsavedTexts }).finally(() =>
        forgetSavedLinkIfPossible(() => savedLinks.secrets.forget(secretId)),
    );
};

export const destroySecret = async (
    shareLinkOrSecretId: string,
    { origin, burnPass, savedLinks }: BurnPassConnection,
): Promise<void> => {
    const secretId = readSecretId(shareLinkOrSecretId, origin);
    const saved = await savedLinks.secrets.find(secretId);

    if (saved?.origin !== origin) {
        throw new CommandError(describeNoSecretFound(secretId));
    }

    await burnPass.destroySecret(secretId, saved.manageToken).catch((error: unknown) => {
        if (error instanceof ConnectionClosedBeforeAnswerError) {
            throw createCommandError(describeDestroyConnectionClosed(error.host, secretId));
        }

        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError(describeSecretAlreadyGone(secretId))
            : error;
    });
    await forgetSavedLinkIfPossible(() => savedLinks.secrets.forget(secretId));
};

const deriveSecretKeyOrRefuseLink = (linkKey: string, passphrase: string) =>
    deriveSecretKey(linkKey, passphrase).catch((error: unknown) => {
        throw error instanceof InvalidLinkKeyError ? new CommandError(CHANGED_LINK_MESSAGE) : error;
    });

const rethrowAsRevealFailure = (error: unknown): never => {
    throw error instanceof ApiRequestError && error.isGone ? new CommandError(SECRET_GONE_MESSAGE) : error;
};

const readSecretId = (shareLinkOrSecretId: string, origin: string): string => {
    const pasted = readPastedLink(shareLinkOrSecretId, origin);

    switch (pasted.kind) {
        case 'shareLink':
            return pasted.shareLink.secretId;
        case 'id':
            return pasted.id;
        default:
            throw createLinkError(pasted, origin, 'destroy');
    }
};
