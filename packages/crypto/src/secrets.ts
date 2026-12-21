import { createRandomKey, fromBase64Url, toBase64Url } from './base64url.ts';
import { importAesKey } from './encryptedText.ts';

export const PBKDF2_ITERATIONS = 210_000;

const LINK_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const KEY_CHECK_PURPOSE = new TextEncoder().encode('burnpass key check');

export interface SecretKey {
    encryptionKey: CryptoKey;
    passphraseProof: string;
    keyCheck: string;
}

export class InvalidLinkKeyError extends Error {
    constructor() {
        super(
            "This link key isn't valid. A link key is 43 characters of letters, digits, - and _, so the link may have been changed or cut short.",
        );
    }
}

const isLinkKey = (linkKey: string): boolean => LINK_KEY_PATTERN.test(linkKey);

export const createLinkKey = (): string => {
    return createRandomKey();
};

export const deriveSecretKey = async (linkKey: string, passphrase: string): Promise<SecretKey> => {
    if (!isLinkKey(linkKey)) {
        throw new InvalidLinkKeyError();
    }

    const linkKeyBytes = fromBase64Url(linkKey);
    const keyCheck = await deriveKeyCheck(linkKeyBytes);

    if (passphrase === '') {
        return { encryptionKey: await importAesKey(linkKeyBytes), passphraseProof: '', keyCheck };
    }

    const passphraseBytes = await stretchPassphrase(passphrase, linkKeyBytes);
    const encryptionHalf = passphraseBytes.slice(0, 32);
    const proofHalf = passphraseBytes.slice(32);

    return {
        encryptionKey: await importAesKey(await sha256(concatBytes(linkKeyBytes, encryptionHalf))),
        passphraseProof: toBase64Url(proofHalf),
        keyCheck,
    };
};

const deriveKeyCheck = async (linkKeyBytes: Uint8Array<ArrayBuffer>): Promise<string> => {
    const hmacKey = await crypto.subtle.importKey('raw', linkKeyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
    ]);
    const signature = await crypto.subtle.sign('HMAC', hmacKey, KEY_CHECK_PURPOSE);

    return toBase64Url(new Uint8Array(signature));
};

const stretchPassphrase = async (
    passphrase: string,
    salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> => {
    const passphraseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, [
        'deriveBits',
    ]);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
        passphraseKey,
        512,
    );

    return new Uint8Array(bits);
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
};

const concatBytes = (first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> => {
    const combined = new Uint8Array(first.length + second.length);
    combined.set(first, 0);
    combined.set(second, first.length);

    return combined;
};
