import { describe, expect, test } from 'vite-plus/test';

import { decrypt, decryptReply, deriveSecretKey, importLabelKey } from '../src/index.ts';
import vectors from './vectors.json' with { type: 'json' };

describe('secrets made on burnpass.link', () => {
    test.each([vectors.secretWithoutPassphrase, vectors.secretWithPassphrase])(
        'open with the link key and passphrase ($plaintext)',
        async ({ linkKey, passphrase, passphraseProof, keyCheck, plaintext, encrypted }) => {
            const secretKey = await deriveSecretKey(linkKey, passphrase);

            expect(secretKey.passphraseProof).toBe(passphraseProof);
            expect(secretKey.keyCheck).toBe(keyCheck);
            await expect(decrypt(encrypted, secretKey.encryptionKey)).resolves.toBe(plaintext);
        },
    );

    test('do not open with the wrong passphrase', async () => {
        const { linkKey, encrypted } = vectors.secretWithPassphrase;
        const secretKey = await deriveSecretKey(linkKey, 'wrong passphrase');

        await expect(decrypt(encrypted, secretKey.encryptionKey)).rejects.toThrow();
    });
});

describe('secret requests made on burnpass.link', () => {
    test('show their label and requester name with the label key', async () => {
        const { labelKey, label, encryptedLabel, requesterName, encryptedRequesterName } = vectors.secretRequest;
        const key = await importLabelKey(labelKey);

        await expect(decrypt(encryptedLabel, key)).resolves.toBe(label);
        await expect(decrypt(encryptedRequesterName, key)).resolves.toBe(requesterName);
    });

    test('open their reply with the requester private key', async () => {
        const { requesterPrivateKey, plaintext, encrypted } = vectors.reply;

        await expect(decryptReply(encrypted, requesterPrivateKey)).resolves.toBe(plaintext);
    });
});
