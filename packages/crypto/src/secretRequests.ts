import { createRandomKey, fromBase64Url, toBase64Url } from './base64url.ts';
import { decrypt, encrypt, importAesKey, type EncryptedText } from './encryptedText.ts';

export interface RequestKeys {
    publicKey: string;
    privateKey: string;
}

export interface EncryptedReply extends EncryptedText {
    publicKey: string;
}

const REQUEST_KEY_ALGORITHM = { name: 'ECDH', namedCurve: 'P-256' } as const;
const REPLY_KEY_CONTEXT = new TextEncoder().encode('burnpass reply v1');

export const createLabelKey = (): string => {
    return createRandomKey();
};

export const importLabelKey = (labelKey: string): Promise<CryptoKey> => {
    return importAesKey(fromBase64Url(labelKey));
};

export const createRequestKeys = async (): Promise<RequestKeys> => {
    const keyPair = await crypto.subtle.generateKey(REQUEST_KEY_ALGORITHM, true, ['deriveBits']);
    const publicKey = await crypto.subtle.exportKey('raw', keyPair.publicKey);
    const privateKey = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);

    return { publicKey: toBase64Url(new Uint8Array(publicKey)), privateKey: toBase64Url(new Uint8Array(privateKey)) };
};

export const encryptReply = async (plaintext: string, requesterPublicKey: string): Promise<EncryptedReply> => {
    const replyKeyPair = await crypto.subtle.generateKey(REQUEST_KEY_ALGORITHM, true, ['deriveBits']);
    const replyPublicKey = new Uint8Array(await crypto.subtle.exportKey('raw', replyKeyPair.publicKey));
    const requesterKey = await crypto.subtle.importKey(
        'raw',
        fromBase64Url(requesterPublicKey),
        REQUEST_KEY_ALGORITHM,
        false,
        [],
    );
    const replyKey = await deriveReplyKey(replyKeyPair.privateKey, requesterKey, replyPublicKey);

    return { ...(await encrypt(plaintext, replyKey)), publicKey: toBase64Url(replyPublicKey) };
};

export const decryptReply = async (reply: EncryptedReply, requesterPrivateKey: string): Promise<string> => {
    const privateKey = await crypto.subtle.importKey(
        'pkcs8',
        fromBase64Url(requesterPrivateKey),
        REQUEST_KEY_ALGORITHM,
        false,
        ['deriveBits'],
    );
    const replyPublicKeyBytes = fromBase64Url(reply.publicKey);
    const replyPublicKey = await crypto.subtle.importKey('raw', replyPublicKeyBytes, REQUEST_KEY_ALGORITHM, false, []);

    return decrypt(reply, await deriveReplyKey(privateKey, replyPublicKey, replyPublicKeyBytes));
};

const deriveReplyKey = async (
    privateKey: CryptoKey,
    publicKey: CryptoKey,
    replyPublicKey: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> => {
    const sharedSecret = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
    const sharedSecretKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);

    return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: replyPublicKey, info: REPLY_KEY_CONTEXT },
        sharedSecretKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
};
