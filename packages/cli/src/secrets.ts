import {
    createLinkKey,
    decrypt,
    deriveSecretKey,
    encrypt,
    readShareLink,
    shareLinkUrl,
    type ShareLink,
} from '@burnpass/crypto';

import { ApiRequestError } from './burnPassClient.ts';
import { CommandError, type BurnPassConnection, type Cli } from './cli.ts';
import type { ExpiryOption } from './expiry.ts';
import { ensureDestinationIsReady, saveRevealedText, type RevealDestination } from './revealDestination.ts';
import { readPassphraseToReveal, type PassphraseToRevealSource } from './secretInput.ts';

export const CHANGED_LINK_MESSAGE =
    'This link looks changed or incomplete. The secret is still safe. Ask the sender for the full link.';

const UNUSABLE_LINK_KEY_ERROR_NAMES = ['DataError', 'InvalidCharacterError'];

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
    const linkKey = createLinkKey();
    const { encryptionKey, passphraseProof, keyCheck } = await deriveSecretKey(linkKey, passphrase);
    const stored = await burnPass.storeSecret({
        encryptedSecret: await encrypt(secret, encryptionKey),
        passphraseProof,
        keyCheck,
        expiresIn,
    });

    await savedLinks.secrets.save(stored.id, { origin, manageToken: stored.manageToken, expiresAt: stored.expiresAt });

    return { shareLink: shareLinkUrl(origin, { secretId: stored.id, linkKey }), secretId: stored.id, expiresIn };
};

export const revealSecret = async (
    { secretId, linkKey }: ShareLink,
    passphraseSource: PassphraseToRevealSource,
    destination: RevealDestination,
    { burnPass, savedLinks, terminal }: Cli,
): Promise<void> => {
    const found = await burnPass.findSecret(secretId).catch(rethrowAsRevealFailure);
    await ensureDestinationIsReady(destination, terminal);

    const passphrase = found.isPassphraseProtected ? await readPassphraseToReveal(passphraseSource, terminal) : '';
    const { encryptionKey, passphraseProof, keyCheck } = await deriveSecretKeyOrRefuseLink(linkKey, passphrase);
    const encryptedSecret = await burnPass
        .revealSecret(secretId, { passphraseProof, keyCheck })
        .catch(rethrowAsRevealFailure);
    const secret = await decrypt(encryptedSecret, encryptionKey).catch(() => {
        throw new CommandError(
            "The link key doesn't open this secret, and the secret is now gone. Ask for a new link.",
        );
    });

    await saveRevealedText(secret, destination, terminal);
    await savedLinks.secrets.forget(secretId);
};

export const destroySecret = async (
    shareLinkOrSecretId: string,
    { burnPass, savedLinks }: BurnPassConnection,
): Promise<void> => {
    const secretId = readSecretId(shareLinkOrSecretId);
    const saved = await savedLinks.secrets.find(secretId);

    if (!saved) {
        throw new CommandError(
            'This computer has no manage token for that secret, so it can only be destroyed from where it was shared. Opening the link also destroys it.',
        );
    }

    await burnPass.destroySecret(secretId, saved.manageToken).catch((error: unknown) => {
        throw error instanceof ApiRequestError && error.isGone
            ? new CommandError("That secret is already gone, so there's nothing to destroy.")
            : error;
    });
    await savedLinks.secrets.forget(secretId);
};

const isUnusableLinkKeyError = (error: unknown): boolean =>
    error instanceof DOMException && UNUSABLE_LINK_KEY_ERROR_NAMES.includes(error.name);

const deriveSecretKeyOrRefuseLink = (linkKey: string, passphrase: string) =>
    deriveSecretKey(linkKey, passphrase).catch((error: unknown) => {
        throw isUnusableLinkKeyError(error) ? new CommandError(CHANGED_LINK_MESSAGE) : error;
    });

const rethrowAsRevealFailure = (error: unknown): never => {
    throw error instanceof ApiRequestError && error.isGone
        ? new CommandError('That secret is gone. It was revealed, destroyed or it expired.')
        : error;
};

const readSecretId = (shareLinkOrSecretId: string): string => {
    if (!URL.canParse(shareLinkOrSecretId)) return shareLinkOrSecretId;

    const shareLink = readShareLink(shareLinkOrSecretId);
    if (!shareLink) throw new CommandError("That isn't a BurnPass share link.");

    return shareLink.secretId;
};
