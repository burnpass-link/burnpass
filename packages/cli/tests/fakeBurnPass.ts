import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { CHANGED_LINK_MESSAGE } from '../src/secrets.ts';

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

export const startFakeBurnPass = async (ids: string[] = []) => {
    const secrets = new Map<string, StoredFakeSecret>();
    const secretRequests = new Map<string, StoredFakeSecretRequest>();
    const revealRequests: string[] = [];
    const requests: string[] = [];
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

    const bearerToken = (request: IncomingMessage) => request.headers.authorization?.replace(/^Bearer /, '');

    const server = createServer(async (request, response) => {
        const route = `${request.method} ${request.url}`;
        requests.push(route);
        const body = await readBody(request);
        const [, , resource, id, ...rest] = (request.url ?? '').split('/');
        const action = rest.join('/');

        if (route === 'POST /api/secrets') {
            const secretId = ids.shift() ?? randomUUID().slice(0, 8);
            const manageToken = randomUUID();
            secrets.set(secretId, { ...body, manageToken });
            return respond(response, 201, { id: secretId, manage_token: manageToken, expires_at: expiresAt });
        }
        if (request.method === 'GET' && resource === 'secrets') {
            const secret = secrets.get(id);
            if (!secret) return respond(response, 410, { message: "We couldn't find a secret for this link." });
            return respond(response, 200, {
                id,
                is_passphrase_protected: secret.passphrase_proof !== '',
                expires_at: expiresAt,
            });
        }
        if (request.method === 'POST' && resource === 'secrets' && action === 'reveal') {
            revealRequests.push(id);
            const secret = secrets.get(id);
            if (!secret) return respond(response, 410, { message: "We couldn't find a secret for this link." });
            if (isKeyCheckRefused(secret, body.key_check)) {
                return respond(response, 422, { errors: { key_check: [CHANGED_LINK_MESSAGE] } });
            }
            if (secret.passphrase_proof !== '' && secret.passphrase_proof !== body.passphrase_proof) {
                return respond(response, 422, { errors: { passphrase: ['That passphrase is incorrect.'] } });
            }
            secrets.delete(id);
            return respond(response, 200, { ciphertext: secret.ciphertext, iv: secret.iv });
        }
        if (request.method === 'DELETE' && resource === 'secrets') {
            const secret = secrets.get(id);
            if (!secret || secret.manageToken !== bearerToken(request)) return respond(response, 404);
            secrets.delete(id);
            return respond(response, 204);
        }
        if (route === 'POST /api/secret-requests') {
            const secretRequestId = ids.shift() ?? randomUUID().slice(0, 8);
            const manageToken = randomUUID();
            secretRequests.set(secretRequestId, { ...body, manageToken, reply: null });
            return respond(response, 201, { id: secretRequestId, manage_token: manageToken, expires_at: expiresAt });
        }

        const secretRequest = secretRequests.get(id);
        if (resource !== 'secret-requests' || !secretRequest) return respond(response, 404);

        if (request.method === 'DELETE' && action === '') {
            if (secretRequest.manageToken !== bearerToken(request)) return respond(response, 404);
            secretRequests.delete(id);
            return respond(response, 204);
        }
        if (request.method === 'POST' && action === 'reply/reveal') {
            if (secretRequest.manageToken !== bearerToken(request)) return respond(response, 410);
            if (!secretRequest.reply) return respond(response, 409, { message: "There's no reply yet." });
            secretRequests.delete(id);
            return respond(response, 200, secretRequest.reply);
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
        stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
};

export type FakeBurnPass = Awaited<ReturnType<typeof startFakeBurnPass>>;
