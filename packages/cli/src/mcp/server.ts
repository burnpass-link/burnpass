import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

import packageJson from '../../package.json' with { type: 'json' };
import { CommandError, createBurnPassConnection, describeFailure, type BurnPassConnection } from '../cli.ts';
import { describeExpiry, EXPIRY_OPTIONS } from '../expiry.ts';
import { describeSavedFile, readFileDestination } from '../revealDestination.ts';
import { readSecretFile } from '../secretInput.ts';
import {
    cancelSecretRequest,
    requestSecret,
    saveReplyToFile,
    SECRET_REQUEST_CANCELLED_MESSAGE,
} from '../secretRequests.ts';
import { destroySecret, SECRET_DESTROYED_MESSAGE, shareSecret, type SharedSecret } from '../secrets.ts';
import { createAllowedFolders, type AllowedFolders } from './allowedFolders.ts';

const SERVER_INSTRUCTIONS = `BurnPass shares secrets as one-time links from burnpass.link. Secrets are encrypted on this computer, so the server only stores ciphertext.
Prefer share_secret_from_file, so the secret never enters the conversation. There is no tool to reveal a secret: replies go straight into a file with save_reply_to_file.
Files must be inside: `;

const expiresInSchema = z.enum(EXPIRY_OPTIONS).default('1d').describe('How long the link works if nobody opens it.');
const envKeySchema = z
    .string()
    .optional()
    .describe('A key in a .env file, such as STRIPE_API_KEY. Leave it out to use the whole file.');
const secretRequestIdSchema = z.string().describe('The secret request id that request_secret returned.');

export const createBurnPassMcpServer = (connection: BurnPassConnection, allowedFolders: AllowedFolders): McpServer => {
    const server = new McpServer(
        { name: 'burnpass', version: packageJson.version },
        { instructions: SERVER_INSTRUCTIONS + allowedFolders.folders.join(', ') },
    );

    server.registerTool(
        'share_secret_from_file',
        {
            title: 'Share a secret from a file',
            description:
                'Reads a secret from a file, or one key from a .env file, encrypts it on this computer and returns a one-time share link. The secret itself never enters the conversation.',
            inputSchema: z.object({
                path: z.string().describe('The file to read, relative to the project folder.'),
                key: envKeySchema,
                expires_in: expiresInSchema,
            }),
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        },
        ({ path, key, expires_in: expiresIn }) =>
            runTool(async () => {
                const realPath = await allowedFolders.resolveFileToRead(path);
                const secret = await readSecretFile(
                    key === undefined ? { kind: 'file', path: realPath } : { kind: 'envFile', path: realPath, key },
                );

                return describeSharedSecret(await shareSecret({ secret, passphrase: '', expiresIn }, connection));
            }),
    );

    server.registerTool(
        'share_secret',
        {
            title: 'Share a secret',
            description:
                'Encrypts a secret given as text and returns a one-time share link. You have seen this secret, so prefer share_secret_from_file whenever the secret is in a file.',
            inputSchema: z.object({
                secret: z.string().min(1).describe('The secret to share.'),
                expires_in: expiresInSchema,
            }),
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        },
        ({ secret, expires_in: expiresIn }) =>
            runTool(async () =>
                describeSharedSecret(await shareSecret({ secret, passphrase: '', expiresIn }, connection)),
            ),
    );

    server.registerTool(
        'destroy_secret',
        {
            title: 'Destroy a shared secret',
            description: 'Destroys a secret shared from this computer, so its link no longer opens.',
            inputSchema: z.object({
                secret_id: z.string().describe('The secret id, or the share link.'),
            }),
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        ({ secret_id: secretId }) =>
            runTool(async () => {
                await destroySecret(secretId, connection);

                return SECRET_DESTROYED_MESSAGE;
            }),
    );

    server.registerTool(
        'request_secret',
        {
            title: 'Ask someone for a secret',
            description:
                'Creates a request link to send to someone, so they can reply with a secret encrypted for this computer only. The key that opens the reply stays on this computer.',
            inputSchema: z.object({
                label: z.string().min(1).max(80).describe('What you are asking for, such as "Stripe API key".'),
                requester_name: z
                    .string()
                    .max(60)
                    .optional()
                    .describe('Who is asking, so they know the request is real.'),
                expires_in: expiresInSchema,
            }),
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        },
        ({ label, requester_name: requesterName = '', expires_in: expiresIn }) =>
            runTool(async () => {
                const requested = await requestSecret({ label, requesterName, expiresIn }, connection);

                return [
                    `Request link: ${requested.requestLink}`,
                    `Send it to the person you're asking. It expires ${describeExpiry(requested.expiresIn)}.`,
                    `When they reply, use save_reply_to_file with secret request id ${requested.secretRequestId}.`,
                ].join('\n');
            }),
    );

    server.registerTool(
        'save_reply_to_file',
        {
            title: 'Save a reply to a file',
            description:
                'Decrypts the reply to a secret request and writes it into a file, or under a key in a .env file. The reply never enters the conversation, and it can only be saved once.',
            inputSchema: z.object({
                secret_request_id: secretRequestIdSchema,
                path: z.string().describe('The file to write, relative to the project folder.'),
                key: z
                    .string()
                    .optional()
                    .describe('A key to set in a .env file, such as STRIPE_API_KEY. Leave it out to write a new file.'),
            }),
            annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
        },
        ({ secret_request_id: secretRequestId, path, key }) =>
            runTool(async () => {
                const destination = readFileDestination(path, key);
                const realPath = await allowedFolders.resolveFileToWrite(path);
                await saveReplyToFile(secretRequestId, { ...destination, path: realPath }, connection);

                return describeSavedFile(destination);
            }),
    );

    server.registerTool(
        'cancel_secret_request',
        {
            title: 'Cancel a secret request',
            description: 'Cancels a secret request, so its request link no longer works.',
            inputSchema: z.object({ secret_request_id: secretRequestIdSchema }),
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        ({ secret_request_id: secretRequestId }) =>
            runTool(async () => {
                await cancelSecretRequest(secretRequestId, connection);

                return SECRET_REQUEST_CANCELLED_MESSAGE;
            }),
    );

    return server;
};

export const serveBurnPassMcp = async (requestedFolders: string[], env: NodeJS.ProcessEnv): Promise<void> => {
    const connection = createBurnPassConnection(env);
    const allowedFolders = await createAllowedFolders(requestedFolders);

    serveStdio(() => createBurnPassMcpServer(connection, allowedFolders));
};

const describeSharedSecret = ({ shareLink, secretId, expiresIn }: SharedSecret): string => {
    return [
        `Share link: ${shareLink}`,
        `It opens once and expires ${describeExpiry(expiresIn)}. Anyone with the link can open it, so send it only to the person who needs it.`,
        `To destroy it before then, use destroy_secret with secret id ${secretId}.`,
    ].join('\n');
};

const runTool = async (useTool: () => Promise<string>): Promise<CallToolResult> => {
    try {
        return { content: [{ type: 'text', text: await useTool() }] };
    } catch (error) {
        const text = error instanceof CommandError ? error.messageForMcp : describeFailure(error);

        return { content: [{ type: 'text', text }], isError: true };
    }
};
