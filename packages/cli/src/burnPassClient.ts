import type { EncryptedReply, EncryptedText, SecretKey } from '@burnpass/crypto';

import packageJson from '../package.json' with { type: 'json' };
import { CommandError } from './commandError.ts';
import type { ExpiryOption } from './expiry.ts';
import {
    describeServerProblem,
    describeUnexpectedStatus,
    describeUnreachableServer,
    INCOMPLETE_RESPONSE_MESSAGE,
    TOO_MANY_REQUESTS_MESSAGE,
} from './serverMessages.ts';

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

export class UnreachableServerError extends CommandError {
    constructor(host: string) {
        const { cli, mcp } = describeUnreachableServer(host);

        super(cli, mcp);
    }
}

export class RevealAnswerLostError extends Error {}

export class ConnectionClosedBeforeAnswerError extends Error {
    constructor(readonly host: string) {
        super(`The connection to ${host} closed before it answered.`);
    }
}

const NOTHING_SENT_CODES = new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
]);

const isTlsHandshakeCode = (code: string): boolean => {
    return /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/.test(code);
};

const readErrorCodes = (error: unknown): string[] => {
    const cause = (error as { cause?: { code?: unknown; errors?: { code?: unknown }[] } } | null)?.cause;
    const codes = [cause?.code, ...(cause?.errors ?? []).map((inner) => inner.code)];

    return codes.filter((code): code is string => typeof code === 'string');
};

const provesNothingWasSent = (error: unknown): boolean => {
    return readErrorCodes(error).some((code) => NOTHING_SENT_CODES.has(code) || isTlsHandshakeCode(code));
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

const LINK_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const isStoredResponseBody = (body: unknown): body is StoredResponseBody => {
    if (!hasTextFields(body, ['id', 'manage_token', 'expires_at'])) {
        return false;
    }

    const hasLinkSafeId = LINK_ID_PATTERN.test(body.id);
    const hasManageToken = body.manage_token !== '';
    const hasExpiryDate = !Number.isNaN(Date.parse(body.expires_at));

    return hasLinkSafeId && hasManageToken && hasExpiryDate;
};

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
        {
            body,
            manageToken,
            isNotRepeatable = false,
        }: { body?: object; manageToken?: string; isNotRepeatable?: boolean } = {},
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

            throw isNotRepeatable && !provesNothingWasSent(error)
                ? new ConnectionClosedBeforeAnswerError(host)
                : new UnreachableServerError(host);
        });

        if (!response.ok) {
            throw new ApiRequestError(await describeFailedResponse(response), response.status);
        }

        return response;
    };

    const readStoredResponse = async (response: Response) => {
        const body: unknown = await response.json().catch(() => null);

        if (!isStoredResponseBody(body)) {
            throw new ApiRequestError(INCOMPLETE_RESPONSE_MESSAGE, 502);
        }

        return { id: body.id, manageToken: body.manage_token, expiresAt: body.expires_at };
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
                isNotRepeatable: true,
            });
            const { ciphertext, iv } = await readRevealAnswer(response, ['ciphertext', 'iv']);

            return { ciphertext, iv };
        },

        destroySecret: async (secretId: string, manageToken: string): Promise<void> => {
            await sendRequest('DELETE', `/secrets/${secretId}`, { manageToken, isNotRepeatable: true });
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
            await sendRequest('DELETE', `/secret-requests/${secretRequestId}`, { manageToken, isNotRepeatable: true });
        },

        revealReply: async (secretRequestId: string, manageToken: string): Promise<EncryptedReply> => {
            const response = await sendRequest('POST', `/secret-requests/${secretRequestId}/reply/reveal`, {
                body: {},
                manageToken,
                isNotRepeatable: true,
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
        return TOO_MANY_REQUESTS_MESSAGE;
    }
    if (response.status >= 500) {
        return describeServerProblem(response.status);
    }

    const body = (await response.json().catch(() => ({}))) as FailedResponseBody;
    const firstFieldError = Object.values(body.errors ?? {})[0]?.[0];

    return firstFieldError ?? body.message ?? describeUnexpectedStatus(response.status);
};
