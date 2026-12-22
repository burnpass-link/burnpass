import type { EncryptedReply, EncryptedText, SecretKey } from '@burnpass/crypto';

import packageJson from '../package.json' with { type: 'json' };
import type { ExpiryOption } from './expiry.ts';

export interface StoredSecret {
    id: string;
    manageToken: string;
    expiresAt: string;
}

export interface FoundSecret {
    isPassphraseProtected: boolean;
    expiresAt: string;
}

export interface StoredSecretRequest {
    id: string;
    manageToken: string;
    expiresAt: string;
}

export type SecretProof = Pick<SecretKey, 'passphraseProof' | 'keyCheck'>;

export interface NewSecret extends SecretProof {
    encryptedSecret: EncryptedText;
    expiresIn: ExpiryOption;
}

export interface NewSecretRequest {
    encryptedLabel: EncryptedText;
    encryptedRequesterName: EncryptedText | null;
    expiresIn: ExpiryOption;
}

export class UnreachableServerError extends Error {
    constructor(host: string) {
        super(`Couldn't reach ${host}. Check your internet connection and try again.`);
    }
}

export class RevealAnswerLostError extends Error {}

export class ConnectionClosedBeforeAnswerError extends Error {
    constructor(readonly host: string) {
        super(`The connection to ${host} closed before it answered.`);
    }
}

const CONNECTION_CLOSED_CODES = new Set(['UND_ERR_SOCKET', 'ECONNRESET']);

const hasConnectionClosed = (error: unknown): boolean => {
    const code = (error as { cause?: { code?: string } } | null)?.cause?.code;

    return code !== undefined && CONNECTION_CLOSED_CODES.has(code);
};

export class ApiRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }

    get isGone(): boolean {
        return this.status === 404 || this.status === 410;
    }

    get isAwaitingReply(): boolean {
        return this.status === 409;
    }
}

interface StoredResponseBody {
    id: string;
    manage_token: string;
    expires_at: string;
}

interface FoundSecretResponseBody {
    is_passphrase_protected: boolean;
    expires_at: string;
}

interface FailedResponseBody {
    message?: string;
    errors?: Record<string, string[]>;
}

export const createBurnPassClient = (origin: string) => {
    const sendRequest = async (
        method: 'GET' | 'POST' | 'DELETE',
        path: string,
        { body, manageToken, opensOnce = false }: { body?: object; manageToken?: string; opensOnce?: boolean } = {},
    ): Promise<Response> => {
        const response = await fetch(`${origin}/api${path}`, {
            method,
            headers: {
                Accept: 'application/json',
                'User-Agent': `burnpass-cli/${packageJson.version}`,
                ...(manageToken ? { Authorization: `Bearer ${manageToken}` } : {}),
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        }).catch((error: unknown) => {
            const host = new URL(origin).host;

            throw opensOnce && hasConnectionClosed(error)
                ? new ConnectionClosedBeforeAnswerError(host)
                : new UnreachableServerError(host);
        });

        if (!response.ok) {
            throw new ApiRequestError(await describeFailedResponse(response), response.status);
        }

        return response;
    };

    const readStoredResponse = async (response: Response) => {
        const { id, manage_token, expires_at } = (await response.json()) as StoredResponseBody;

        return { id, manageToken: manage_token, expiresAt: expires_at };
    };

    return {
        storeSecret: async ({
            encryptedSecret,
            passphraseProof,
            keyCheck,
            expiresIn,
        }: NewSecret): Promise<StoredSecret> => {
            const response = await sendRequest('POST', '/secrets', {
                body: {
                    ...encryptedSecret,
                    passphrase_proof: passphraseProof,
                    key_check: keyCheck,
                    expires_in: expiresIn,
                },
            });

            return readStoredResponse(response);
        },

        findSecret: async (secretId: string): Promise<FoundSecret> => {
            const response = await sendRequest('GET', `/secrets/${secretId}`);
            const { is_passphrase_protected, expires_at } = (await response.json()) as FoundSecretResponseBody;

            return { isPassphraseProtected: is_passphrase_protected, expiresAt: expires_at };
        },

        revealSecret: async (secretId: string, { passphraseProof, keyCheck }: SecretProof): Promise<EncryptedText> => {
            const response = await sendRequest('POST', `/secrets/${secretId}/reveal`, {
                body: { passphrase_proof: passphraseProof, key_check: keyCheck },
                opensOnce: true,
            });
            const { ciphertext, iv } = await readRevealAnswer(response, ['ciphertext', 'iv']);

            return { ciphertext, iv };
        },

        destroySecret: async (secretId: string, manageToken: string): Promise<void> => {
            await sendRequest('DELETE', `/secrets/${secretId}`, { manageToken });
        },

        storeSecretRequest: async ({
            encryptedLabel,
            encryptedRequesterName,
            expiresIn,
        }: NewSecretRequest): Promise<StoredSecretRequest> => {
            const response = await sendRequest('POST', '/secret-requests', {
                body: {
                    label_ciphertext: encryptedLabel.ciphertext,
                    label_iv: encryptedLabel.iv,
                    requester_name_ciphertext: encryptedRequesterName?.ciphertext ?? '',
                    requester_name_iv: encryptedRequesterName?.iv ?? '',
                    expires_in: expiresIn,
                },
            });

            return readStoredResponse(response);
        },

        cancelSecretRequest: async (secretRequestId: string, manageToken: string): Promise<void> => {
            await sendRequest('DELETE', `/secret-requests/${secretRequestId}`, { manageToken });
        },

        revealReply: async (secretRequestId: string, manageToken: string): Promise<EncryptedReply> => {
            const response = await sendRequest('POST', `/secret-requests/${secretRequestId}/reply/reveal`, {
                body: {},
                manageToken,
                opensOnce: true,
            });
            const { ciphertext, iv, public_key } = await readRevealAnswer(response, ['ciphertext', 'iv', 'public_key']);

            return { ciphertext, iv, publicKey: public_key };
        },
    };
};

const readRevealAnswer = async <Field extends string>(
    response: Response,
    fields: Field[],
): Promise<Record<Field, string>> => {
    const answer: unknown = await response.json().catch(() => null);

    if (!hasTextFields(answer, fields)) {
        throw new RevealAnswerLostError();
    }

    return answer;
};

const hasTextFields = <Field extends string>(answer: unknown, fields: Field[]): answer is Record<Field, string> => {
    return (
        typeof answer === 'object' &&
        answer !== null &&
        fields.every((field) => typeof (answer as Record<string, unknown>)[field] === 'string')
    );
};

export type BurnPassClient = ReturnType<typeof createBurnPassClient>;

const describeFailedResponse = async (response: Response): Promise<string> => {
    if (response.status === 429) {
        return 'Too many tries in a row. Wait a minute and try again.';
    }
    if (response.status >= 500) {
        return 'BurnPass had a problem on its side. Try again in a minute.';
    }

    const body = (await response.json().catch(() => ({}))) as FailedResponseBody;
    const firstFieldError = Object.values(body.errors ?? {})[0]?.[0];

    return firstFieldError ?? body.message ?? `BurnPass answered with HTTP ${response.status}.`;
};
