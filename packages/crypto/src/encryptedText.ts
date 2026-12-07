import { fromBase64Url, toBase64Url } from './base64url.ts';

export interface EncryptedText {
    ciphertext: string;
    iv: string;
}

export const encrypt = async (plaintext: string, key: CryptoKey): Promise<EncryptedText> => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));

    return { ciphertext: toBase64Url(new Uint8Array(ciphertext)), iv: toBase64Url(iv) };
};

export const decrypt = async (encrypted: EncryptedText, key: CryptoKey): Promise<string> => {
    const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64Url(encrypted.iv) },
        key,
        fromBase64Url(encrypted.ciphertext),
    );

    return new TextDecoder().decode(plaintext);
};

export const importAesKey = (bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> => {
    return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
};
