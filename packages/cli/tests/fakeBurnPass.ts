import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { CHANGED_LINK_MESSAGE } from '../src/outcomeMessages.ts';

export interface StoredFakeSecret {
    ciphertext: string;
    iv: string;
    passphrase_proof: string;
    key_check?: string;
    expires_in: string;
    manageToken: string;
}

export interface StoredFakeSecretRequest {
    label_ciphertext: string;
    label_iv: string;
    requester_name_ciphertext: string;
    requester_name_iv: string;
    manageToken: string;
    reply: { ciphertext: string; iv: string; public_key: string } | null;
}

const haveBothKeyChecks = (storedKeyCheck: string | undefined, sentKeyCheck: string | undefined): boolean =>
    Boolean(storedKeyCheck) && Boolean(sentKeyCheck);

const isKeyCheckRefused = (secret: StoredFakeSecret, sentKeyCheck: string | undefined): boolean => {
    if (!haveBothKeyChecks(secret.key_check, sentKeyCheck)) {
        return false;
    }

    return secret.key_check !== sentKeyCheck;
};

export type RevealAnswer = 'intact' | 'cut off' | 'not json' | 'closed' | 'missing fields';

export const startFakeBurnPass = async (ids: string[] = []) => {
    const secrets = new Map<string, StoredFakeSecret>();
    const secretRequests = new Map<string, StoredFakeSecretRequest>();
    const revealRequests: string[] = [];
    const requests: string[] = [];
    const behaviour = {
        revealAnswer: 'intact' as RevealAnswer,
        beforeStoring: undefined as (() => Promise<void>) | undefined,
        beforeRevealingReply: undefined as (() => Promise<void>) | undefined,
    };
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

    const respond = (response: ServerResponse, status: number, body?: object) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(body ? JSON.stringify(body) : undefined);
    };

    const readBody = async (request: IncomingMessage) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);

        return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    };

    const answerWithRevealed = (response: ServerResponse, revealed: object) => {
        if (behaviour.revealAnswer === 'not json') {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end('<html>Bad gateway</html>');
        } else if (behaviour.revealAnswer === 'missing fields') {
            respond(response, 200, {});
        } else if (behaviour.revealAnswer === 'closed') {
            response.destroy();
        } else if (behaviour.revealAnswer === 'cut off') {
            response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '5000' });
            response.write('{"cipher', () => response.destroy());
        } else {
            respond(response, 200, revealed);
        }
    };

    const bearerToken = (request: IncomingMessage) => request.headers.authorization?.replace(/^Bearer /, '');

    const isPassphraseWrong = (secret: StoredFakeSecret, sentProof: string): boolean => {
        return secret.passphrase_proof !== '' && secret.passphrase_proof !== sentProof;
    };

    const server = createServer(async (request, response) => {
        const route = `${request.method} ${request.url}`;
        requests.push(route);
        const body = await readBody(request);
        const [, , resource, id, ...rest] = (request.url ?? '').split('/');
        const action = rest.join('/');
        const isCall = (method: string, resourceName: string, actionName?: string): boolean => {
            return (
                request.method === method &&
                resource === resourceName &&
                (actionName === undefined || action === actionName)
            );
        };
        const isManageTokenWrong = (stored: { manageToken: string } | undefined): boolean => {
            return !stored || stored.manageToken !== bearerToken(request);
        };
        const isNotASecretRequest = (stored: StoredFakeSecretRequest | undefined): stored is undefined => {
            return resource !== 'secret-requests' || !stored;
        };

        if (route === 'POST /api/secrets') {
            await behaviour.beforeStoring?.();
            const secretId = ids.shift() ?? randomUUID().slice(0, 8);
            const manageToken = randomUUID();
            secrets.set(secretId, { ...body, manageToken });
            return respond(response, 201, { id: secretId, manage_token: manageToken, expires_at: expiresAt });
        }
        if (isCall('GET', 'secrets')) {
            const secret = secrets.get(id);
            if (!secret) {
                return respond(response, 410, { message: "We couldn't find a secret for this link." });
            }
            return respond(response, 200, {
                id,
                is_passphrase_protected: secret.passphrase_proof !== '',
                expires_at: expiresAt,
            });
        }
        if (isCall('POST', 'secrets', 'reveal')) {
            revealRequests.push(id);
            const secret = secrets.get(id);
            if (!secret) {
                return respond(response, 410, { message: "We couldn't find a secret for this link." });
            }
            if (isKeyCheckRefused(secret, body.key_check)) {
                return respond(response, 422, { errors: { key_check: [CHANGED_LINK_MESSAGE] } });
            }
            if (isPassphraseWrong(secret, body.passphrase_proof)) {
                return respond(response, 422, { errors: { passphrase: ['That passphrase is incorrect.'] } });
            }
            secrets.delete(id);
            return answerWithRevealed(response, { ciphertext: secret.ciphertext, iv: secret.iv });
        }
        if (isCall('DELETE', 'secrets')) {
            const secret = secrets.get(id);
            if (isManageTokenWrong(secret)) {
                return respond(response, 404);
            }
            secrets.delete(id);
            return respond(response, 204);
        }
        if (route === 'POST /api/secret-requests') {
            await behaviour.beforeStoring?.();
            const secretRequestId = ids.shift() ?? randomUUID().slice(0, 8);
            const manageToken = randomUUID();
            secretRequests.set(secretRequestId, { ...body, manageToken, reply: null });
            return respond(response, 201, { id: secretRequestId, manage_token: manageToken, expires_at: expiresAt });
        }

        const secretRequest = secretRequests.get(id);
        if (isNotASecretRequest(secretRequest)) {
            return respond(response, 404);
        }

        if (isCall('DELETE', 'secret-requests', '')) {
            if (isManageTokenWrong(secretRequest)) {
                return respond(response, 404);
            }
            secretRequests.delete(id);
            return respond(response, 204);
        }
        if (isCall('POST', 'secret-requests', 'reply/reveal')) {
            await behaviour.beforeRevealingReply?.();
            if (isManageTokenWrong(secretRequest)) {
                return respond(response, 410);
            }
            if (!secretRequest.reply) {
                return respond(response, 409, { message: "There's no reply yet." });
            }
            secretRequests.delete(id);
            return answerWithRevealed(response, secretRequest.reply);
        }

        return respond(response, 404);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    return {
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        secrets,
        secretRequests,
        revealRequests,
        requests,
        ids,
        behaviour,
        stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
};

export type FakeBurnPass = Awaited<ReturnType<typeof startFakeBurnPass>>;
