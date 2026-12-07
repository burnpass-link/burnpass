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
import { CommandError, type Cli } from './cli.ts';
import { describeExpiry, type ExpiryOption } from './expiry.ts';
import { ensureDestinationIsReady, saveRevealedText, type RevealDestination } from './revealDestination.ts';
import {
    readPassphrase,
    readPassphraseToReveal,
    readSecret,
    type PassphraseSource,
    type PassphraseToRevealSource,
    type SecretSource,
} from './secretInput.ts';

export interface ShareSecretOptions {
    secretSource: SecretSource;
    passphraseSource: PassphraseSource;
    expiresIn: ExpiryOption;
}

export const shareSecret = async (
    { secretSource, passphraseSource, expiresIn }: ShareSecretOptions,
    { origin, burnPass, savedLinks, terminal }: Cli,
): Promise<void> => {
    const secret = await readSecret(secretSource, terminal);
    const passphrase = await readPassphrase(passphraseSource, terminal);
    const linkKey = createLinkKey();
    const { encryptionKey, passphraseProof } = await deriveSecretKey(linkKey, passphrase);
    const stored = await burnPass.storeSecret({
        encryptedSecret: await encrypt(secret, encryptionKey),
        passphraseProof,
        expiresIn,
    });

    await savedLinks.secrets.save(stored.id, { origin, manageToken: stored.manageToken, expiresAt: stored.expiresAt });

    terminal.writeOutput(shareLinkUrl(origin, { secretId: stored.id, linkKey }));
    terminal.writeNotice(`This link works once and expires ${describeExpiry(expiresIn)}.`);
    terminal.writeNotice(`To destroy it before then, run: burnpass destroy ${stored.id}`);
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
    const { encryptionKey, passphraseProof } = await deriveSecretKey(linkKey, passphrase);
    const encryptedSecret = await burnPass.revealSecret(secretId, passphraseProof).catch(rethrowAsRevealFailure);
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
    { burnPass, savedLinks, terminal }: Cli,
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

    terminal.writeNotice('Destroyed. The link no longer opens.');
};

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
