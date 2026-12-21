import { expect, test } from 'vite-plus/test';

import {
    createLabelKey,
    createLinkKey,
    createRequestKeys,
    decrypt,
    decryptReply,
    deriveSecretKey,
    encrypt,
    encryptReply,
    importLabelKey,
} from '../src/index.ts';

test('a secret encrypted with a passphrase opens with the same link key and passphrase', async () => {
    const linkKey = createLinkKey();
    const { encryptionKey, passphraseProof } = await deriveSecretKey(linkKey, 'river-otter');

    const encrypted = await encrypt('staging-db-password', encryptionKey);
    const reopened = await deriveSecretKey(linkKey, 'river-otter');

    expect(reopened.passphraseProof).toBe(passphraseProof);
    await expect(decrypt(encrypted, reopened.encryptionKey)).resolves.toBe('staging-db-password');
});

test('the key check is the same for the same link key and does not depend on the passphrase', async () => {
    const linkKey = createLinkKey();

    const withoutPassphrase = await deriveSecretKey(linkKey, '');
    const withPassphrase = await deriveSecretKey(linkKey, 'river-otter');

    expect(withoutPassphrase.keyCheck).toBe(withPassphrase.keyCheck);
    expect(withoutPassphrase.keyCheck).not.toBe((await deriveSecretKey(createLinkKey(), '')).keyCheck);
});

test('the key check does not contain the link key', async () => {
    const linkKey = createLinkKey();

    const { keyCheck } = await deriveSecretKey(linkKey, '');

    expect(keyCheck).not.toBe(linkKey);
    expect(keyCheck).not.toContain(linkKey);
});

test('a label encrypted with a label key opens with the same label key', async () => {
    const labelKey = createLabelKey();

    const encrypted = await encrypt('Stripe test key', await importLabelKey(labelKey));

    await expect(decrypt(encrypted, await importLabelKey(labelKey))).resolves.toBe('Stripe test key');
});

test('a reply opens only with the private key of the request it answers', async () => {
    const requestKeys = await createRequestKeys();
    const otherRequestKeys = await createRequestKeys();

    const reply = await encryptReply('office-guest-4417', requestKeys.publicKey);

    expect(reply.ciphertext).not.toContain('office-guest-4417');
    await expect(decryptReply(reply, requestKeys.privateKey)).resolves.toBe('office-guest-4417');
    await expect(decryptReply(reply, otherRequestKeys.privateKey)).rejects.toThrow();
});
