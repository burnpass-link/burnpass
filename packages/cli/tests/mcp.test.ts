import { decrypt, deriveSecretKey, encryptReply, readRequestLink, readShareLink } from '@burnpass/crypto';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';

import { createBurnPassConnection } from '../src/cli.ts';
import { UNSAVED_TEXT_PREFIX } from '../src/unsavedTexts.ts';
import { createAllowedFolders } from '../src/mcp/allowedFolders.ts';
import { createBurnPassMcpServer } from '../src/mcp/server.ts';
import { startFakeBurnPass, type FakeBurnPass } from './fakeBurnPass.ts';

let burnPass: FakeBurnPass;
let workDirectory: string;
let projectFolder: string;
let client: Client;

beforeEach(async () => {
    burnPass = await startFakeBurnPass();
    workDirectory = await mkdtemp(join(tmpdir(), 'burnpass-mcp-'));
    projectFolder = join(workDirectory, 'project');
    await mkdir(projectFolder);

    const connection = createBurnPassConnection({
        BURNPASS_ORIGIN: burnPass.origin,
        XDG_CONFIG_HOME: join(workDirectory, 'config'),
    });
    const server = createBurnPassMcpServer(connection, await createAllowedFolders([projectFolder]));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'burnpass-test', version: '1.0.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);
});

afterEach(async () => {
    await client.close();
    await burnPass.stop();
});

const callTool = async (name: string, toolArguments: Record<string, unknown>) => {
    const { content, isError = false } = await client.callTool({ name, arguments: toolArguments });
    const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

    return { text, isError };
};

const findLink = (text: string, linkName: string): string => {
    return new RegExp(`${linkName}: (\\S+)`).exec(text)![1];
};

const openSharedSecret = async (shareLink: string) => {
    const { secretId, linkKey } = readShareLink(shareLink)!;
    const { encryptionKey } = await deriveSecretKey(linkKey, '');

    return decrypt(burnPass.secrets.get(secretId)!, encryptionKey);
};

const replyTo = async (requestLink: string, reply: string) => {
    const { secretRequestId, keys } = readRequestLink(requestLink)!;
    const { publicKey, ...encrypted } = await encryptReply(reply, keys.publicKey);
    burnPass.secretRequests.get(secretRequestId)!.reply = { ...encrypted, public_key: publicKey };

    return secretRequestId;
};

test('the server offers tools to share, destroy, request, save and cancel, and none to reveal', async () => {
    const { tools } = await client.listTools();

    expect(tools.map(({ name }) => name).sort()).toEqual([
        'cancel_secret_request',
        'destroy_secret',
        'request_secret',
        'save_reply_to_file',
        'share_secret',
        'share_secret_from_file',
    ]);
    expect(tools.find(({ name }) => name === 'destroy_secret')?.annotations?.destructiveHint).toBe(true);
    expect(tools.every(({ title }) => title)).toBe(true);
});

test('a key from a .env file is shared without the secret reaching the conversation', async () => {
    await writeFile(join(projectFolder, '.env'), 'APP_NAME=shop\nDB_PASSWORD=staging-db-password\n');

    const shared = await callTool('share_secret_from_file', { path: '.env', key: 'DB_PASSWORD' });

    expect(shared.isError).toBe(false);
    expect(shared.text).not.toContain('staging-db-password');
    expect(await openSharedSecret(findLink(shared.text, 'Share link'))).toBe('staging-db-password');
});

test('files outside the project folder are refused', async () => {
    await writeFile(join(workDirectory, 'id_ed25519'), 'private key');
    await symlink(join(workDirectory, 'id_ed25519'), join(projectFolder, 'innocent.txt'));

    const attempts = await Promise.all(
        ['../id_ed25519', join(workDirectory, 'id_ed25519'), 'innocent.txt'].map((path) =>
            callTool('share_secret_from_file', { path }),
        ),
    );

    expect(attempts.every(({ isError, text }) => isError && text.includes('outside the folders'))).toBe(true);
    expect(burnPass.secrets.size).toBe(0);
});

test('a secret given as text is shared as a link', async () => {
    const shared = await callTool('share_secret', { secret: 'office-wifi-2291', expires_in: '1h' });

    expect(shared.text).toContain('expires in 1 hour');
    expect(await openSharedSecret(findLink(shared.text, 'Share link'))).toBe('office-wifi-2291');
});

test('a shared secret is destroyed by its id', async () => {
    const shared = await callTool('share_secret', { secret: 'office-wifi-2291' });
    const { secretId } = readShareLink(findLink(shared.text, 'Share link'))!;

    const destroyed = await callTool('destroy_secret', { secret_id: secretId });

    expect(destroyed.isError).toBe(false);
    expect(burnPass.secrets.has(secretId)).toBe(false);
});

test('a reply is saved into a .env file without reaching the conversation', async () => {
    await writeFile(join(projectFolder, '.env'), 'APP_NAME=shop\n');
    const requested = await callTool('request_secret', { label: 'Stripe API key', requester_name: 'Sam' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: '.env',
        key: 'STRIPE_API_KEY',
    });

    expect(saved).toEqual({ text: 'Saved the secret to .env as STRIPE_API_KEY.', isError: false });
    expect(parseEnv(await readFile(join(projectFolder, '.env'), 'utf8'))).toEqual({
        APP_NAME: 'shop',
        STRIPE_API_KEY: 'sk_live_51Hx',
    });
});

test('a reply is not saved outside the project folder, and stays waiting', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: '../stolen.txt' });

    expect(saved.isError).toBe(true);
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('a secret request is cancelled by its id', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const { secretRequestId } = readRequestLink(findLink(requested.text, 'Request link'))!;

    const cancelled = await callTool('cancel_secret_request', { secret_request_id: secretRequestId });

    expect(cancelled.isError).toBe(false);
    expect(burnPass.secretRequests.has(secretRequestId)).toBe(false);
});

test('the home folder is refused as a project folder', async () => {
    await expect(createAllowedFolders([homedir()])).rejects.toThrow('too broad');
});

test('a reply that cannot be written into a .env file is kept in a private file and stays out of the conversation', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), `it's "a" \`b\``);

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: '.env',
        key: 'STRIPE_API_KEY',
    });
    const unsavedDirectory = join(workDirectory, 'config', 'burnpass');
    const [unsavedName] = (await readdir(unsavedDirectory)).filter((name) => name.startsWith(UNSAVED_TEXT_PREFIX));

    expect(saved.isError).toBe(true);
    expect(saved.text).toBe(
        `Couldn't save the secret to ${join(await realpath(projectFolder), '.env')}. It's been saved to ${join(unsavedDirectory, unsavedName)} instead. Copy the secret and delete the file.`,
    );
    expect(await readFile(join(unsavedDirectory, unsavedName), 'utf8')).toBe(`it's "a" \`b\``);
});

test('a reply is not opened when the folder to save it in does not exist', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'missing/key.txt' });

    expect(saved.isError).toBe(true);
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('a reply is still saved when the saved links cannot be updated', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    const configFolder = join(workDirectory, 'config', 'burnpass');
    await chmod(join(configFolder, 'links.json'), 0o400);
    await chmod(configFolder, 0o500);

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'stripe.txt' });
    await chmod(configFolder, 0o700);

    expect(saved).toEqual({ text: 'Saved the secret to stripe.txt.', isError: false });
    expect(await readFile(join(projectFolder, 'stripe.txt'), 'utf8')).toBe('sk_live_51Hx');
});

test('a reply is not saved onto a file that already exists, and the tool asks for a key, not a flag', async () => {
    await writeFile(join(projectFolder, 'stripe.txt'), 'keep me');
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'stripe.txt' });

    expect(saved.isError).toBe(true);
    expect(saved.text).toContain('a key');
    expect(saved.text).not.toContain('--as');
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('eight requests made in one go keep all eight reply links', async () => {
    const requested = await Promise.all(
        Array.from({ length: 8 }, (_, number) => callTool('request_secret', { label: `Key number ${number}` })),
    );

    const { secretRequests } = JSON.parse(
        await readFile(join(workDirectory, 'config', 'burnpass', 'links.json'), 'utf8'),
    );

    expect(requested.map(({ isError }) => isError)).toEqual(Array(8).fill(false));
    expect(Object.keys(secretRequests)).toHaveLength(8);
    expect(burnPass.secretRequests.size).toBe(8);
});
