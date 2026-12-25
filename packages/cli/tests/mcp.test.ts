import { decrypt, deriveSecretKey, encryptReply, readRequestLink, readShareLink } from '@burnpass/crypto';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
    expect(saved.text).toContain(
        `Couldn't save the secret to .env. It's been saved to ${join(unsavedDirectory, unsavedName)}`,
    );
    expect(saved.text).not.toContain('Copy the secret');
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
    expect(saved.text).toContain('set key');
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

const MENTIONS_COMMAND_LINE = /burnpass |--[a-z]|burnpass$/;

test.each([
    ['share_secret_from_file', { path: '.env', key: '' }],
    ['share_secret_from_file', { path: '.env', key: '   ' }],
])('%s with an empty key shares nothing, not the whole file', async (name, toolArguments) => {
    await writeFile(join(projectFolder, '.env'), 'DB_PASSWORD=staging-db-password\n');

    const refused = await callTool(name, toolArguments);

    expect(refused.isError).toBe(true);
    expect(refused.text).toBe('The key is empty.');
    expect(burnPass.secrets.size).toBe(0);
});

test('save_reply_to_file with an empty key leaves the reply unopened and writes nothing', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    await writeFile(join(projectFolder, '.env'), 'APP_NAME=shop\n');

    const refused = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: '.env', key: '' });

    expect(refused.isError).toBe(true);
    expect(refused.text).toBe('The key is empty.');
    expect(burnPass.secretRequests.get(secretRequestId)!.reply).toBeTruthy();
    expect(await readFile(join(projectFolder, '.env'), 'utf8')).toBe('APP_NAME=shop\n');
});

test.each(['share_secret_from_file', 'save_reply_to_file'])('%s with an empty path says so', async (name) => {
    const refused = await callTool(name, { path: '', secret_request_id: 'abc123' });

    expect(refused).toEqual({ text: 'The path is empty.', isError: true });
});

test('the words an AI tool is shown never name the command line', async () => {
    await writeFile(join(projectFolder, '.env'), 'APP_NAME=shop\n');
    await writeFile(join(projectFolder, 'taken.txt'), 'already here');
    const shared = await callTool('share_secret', { secret: 'office-wifi-2291' });
    const shareLink = findLink(shared.text, 'Share link');
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    const calls: [string, Record<string, unknown>][] = [
        ['share_secret_from_file', { path: '.env', key: 'NOPE' }],
        ['share_secret_from_file', { path: '.env', key: '' }],
        ['share_secret_from_file', { path: '../outside.txt' }],
        ['share_secret_from_file', { path: '' }],
        ['destroy_secret', { secret_id: 'hello world' }],
        ['destroy_secret', { secret_id: 'https://burnpass.link/about' }],
        ['destroy_secret', { secret_id: findLink(requested.text, 'Request link') }],
        ['destroy_secret', { secret_id: '' }],
        ['destroy_secret', { secret_id: 'never-heard-of-1234567' }],
        ['cancel_secret_request', { secret_request_id: 'hello world' }],
        ['cancel_secret_request', { secret_request_id: shareLink }],
        ['cancel_secret_request', { secret_request_id: '' }],
        ['cancel_secret_request', { secret_request_id: 'never-heard-of-1234567' }],
        ['save_reply_to_file', { secret_request_id: 'never-heard-of-1234567', path: 'new.txt' }],
        ['save_reply_to_file', { secret_request_id: '', path: 'new.txt' }],
        ['save_reply_to_file', { secret_request_id: 'hello world', path: 'new.txt' }],
        ['save_reply_to_file', { secret_request_id: shareLink, path: 'new.txt' }],
        ['save_reply_to_file', { secret_request_id: secretRequestId, path: 'taken.txt' }],
        ['save_reply_to_file', { secret_request_id: secretRequestId, path: 'new.txt', key: '' }],
        ['save_reply_to_file', { secret_request_id: secretRequestId, path: 'new.txt', key: '1BAD' }],
        ['request_secret', { label: '   ' }],
    ];

    for (const [name, toolArguments] of calls) {
        const refused = await callTool(name, toolArguments);

        expect({ name, toolArguments, isError: refused.isError }).toEqual({ name, toolArguments, isError: true });
        expect({ name, toolArguments, text: refused.text.match(MENTIONS_COMMAND_LINE) }).toEqual({
            name,
            toolArguments,
            text: null,
        });
    }
});

test('a blank label is refused for an AI tool too, in its own words', async () => {
    const refused = await callTool('request_secret', { label: '   ' });

    expect(refused).toEqual({ text: 'The label is empty.', isError: true });
    expect(burnPass.secretRequests.size).toBe(0);
});

test('a secret that was already destroyed is answered like an unknown id', async () => {
    const shared = await callTool('share_secret', { secret: 'office-wifi-2291' });
    const { secretId } = readShareLink(findLink(shared.text, 'Share link'))!;
    await callTool('destroy_secret', { secret_id: secretId });

    const destroyedAgain = await callTool('destroy_secret', { secret_id: secretId });
    const unknown = await callTool('destroy_secret', { secret_id: 'never-heard-of-1234567' });

    expect(destroyedAgain.text).toBe(`No secret found for ${secretId}.`);
    expect(unknown.text).toBe('No secret found for never-heard-of-1234567.');
    expect(destroyedAgain.isError).toBe(true);
});

test('blank ids act as if nothing was given', async () => {
    const destroyed = await callTool('destroy_secret', { secret_id: ' ' });
    const cancelled = await callTool('cancel_secret_request', { secret_request_id: ' ' });

    expect(destroyed.text).toBe('secret_id is empty.');
    expect(cancelled.text).toBe('secret_request_id is empty.');
});

test('a reply link and a share link are accepted where the tool says they are', async () => {
    const shared = await callTool('share_secret', { secret: 'office-wifi-2291' });
    const shareLink = findLink(shared.text, 'Share link');
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const { secretRequestId } = readRequestLink(findLink(requested.text, 'Request link'))!;
    const replyLink = JSON.parse(await readFile(join(workDirectory, 'config', 'burnpass', 'links.json'), 'utf8'))
        .secretRequests[secretRequestId].replyLink as string;

    const destroyed = await callTool('destroy_secret', { secret_id: shareLink });
    const cancelled = await callTool('cancel_secret_request', { secret_request_id: replyLink });

    expect([destroyed.isError, cancelled.isError]).toEqual([false, false]);
    expect(burnPass.secrets.size).toBe(0);
});

test('share_secret with an empty secret shares nothing', async () => {
    const refused = await callTool('share_secret', { secret: '' });

    expect(refused).toEqual({ text: 'The secret is empty.', isError: true });
    expect(burnPass.secrets.size).toBe(0);
});

test('each tool names its own input when the id is not valid', async () => {
    const destroyed = await callTool('destroy_secret', { secret_id: 'hello world' });
    const cancelled = await callTool('cancel_secret_request', { secret_request_id: 'hello world' });
    const saved = await callTool('save_reply_to_file', { secret_request_id: 'hello world', path: 'x.txt' });

    expect(destroyed.text).toContain('secret_id');
    expect(destroyed.text).not.toContain('secret_request_id');
    expect(cancelled.text).toContain('secret_request_id');
    expect(saved.text).toContain('secret_request_id');
});

test('a reply whose connection closed before the answer tells an AI tool to call save_reply_to_file again, not to run the CLI', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    burnPass.behaviour.revealAnswer = 'closed';

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'key.txt' });

    expect(saved.isError).toBe(true);
    expect(saved.text).toContain('save_reply_to_file');
    expect(saved.text).not.toContain('burnpass reveal');
});

test('a reply that was cut off after it was deleted tells an AI tool to make a new request with request_secret', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    burnPass.behaviour.revealAnswer = 'cut off';

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'key.txt' });

    expect(saved.isError).toBe(true);
    expect(saved.text).toContain('request_secret');
    expect(saved.text).not.toContain('burnpass');
    expect(burnPass.secretRequests.has(secretRequestId)).toBe(false);
});

test('a reply that cannot be decrypted tells an AI tool to make a new request with request_secret', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const { secretRequestId } = readRequestLink(findLink(requested.text, 'Request link'))!;
    burnPass.secretRequests.get(secretRequestId)!.reply = {
        ciphertext: 'AAAA',
        iv: 'AAAAAAAAAAAAAAAA',
        public_key: 'AAAA',
    } as never;

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'key.txt' });

    expect(saved.isError).toBe(true);
    expect(saved.text).toContain('request_secret');
    expect(saved.text).not.toContain('burnpass');
});

test('a label of more than 80 characters is refused and nothing is requested', async () => {
    const refused = await callTool('request_secret', { label: 'a'.repeat(81) });

    expect(refused.isError).toBe(true);
    expect(burnPass.secretRequests.size).toBe(0);
});

test('a save with a key does not write outside the project folder through a link to a file that does not exist yet', async () => {
    const outsideFile = join(workDirectory, 'outside', 'planted.env');
    await mkdir(join(workDirectory, 'outside'));
    await symlink(outsideFile, join(projectFolder, 'link.env'));
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: 'link.env',
        key: 'STRIPE_KEY',
    });

    expect(saved.isError).toBe(true);
    expect(saved.text).toContain('outside the folders');
    expect(await readFile(outsideFile, 'utf8').catch(() => null)).toBeNull();
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('a link to a file that does not exist yet inside the project folder is still written', async () => {
    await symlink(join(projectFolder, 'real.env'), join(projectFolder, 'link.env'));
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: 'link.env',
        key: 'STRIPE_KEY',
    });

    expect(saved.isError).toBe(false);
    expect(parseEnv(await readFile(join(projectFolder, 'real.env'), 'utf8')).STRIPE_KEY).toBe('sk_live_51Hx');
});

test.each([['cancel_secret_request'], ['save_reply_to_file']])(
    '%s given a reply link with its keys cut off tells the AI tool which id to use, not to copy the link again',
    async (tool) => {
        const { secretRequestId } = readRequestLink(
            findLink((await callTool('request_secret', { label: 'Stripe API key' })).text, 'Request link'),
        )!;
        const cutOffLink = `${burnPass.origin}/r/${secretRequestId}/reply#cut`;

        const refused = await callTool(tool, { secret_request_id: cutOffLink, path: 'key.txt' });

        expect(refused.isError).toBe(true);
        expect(refused.text).toContain('request_secret');
        expect(refused.text).not.toContain('Copy the whole link');
    },
);

test('a folder swapped for a link outside while the reply is being opened keeps the reply out of that folder', async () => {
    const outsideFolder = join(workDirectory, 'outside');
    await mkdir(outsideFolder);
    await mkdir(join(projectFolder, 'rdir'));
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    burnPass.behaviour.beforeRevealingReply = async () => {
        await rm(join(projectFolder, 'rdir'), { recursive: true });
        await symlink(outsideFolder, join(projectFolder, 'rdir'));
    };

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'rdir/race.txt' });

    expect(saved.isError).toBe(true);
    expect(await readdir(outsideFolder)).toEqual([]);
    expect(await readdir(join(workDirectory, 'config', 'burnpass'))).toContainEqual(
        expect.stringContaining(UNSAVED_TEXT_PREFIX),
    );
});

test('a .env file swapped for a link outside while the reply is being opened is left alone', async () => {
    const outsideFile = join(workDirectory, 'outside.env');
    await writeFile(outsideFile, 'A=1\n');
    await writeFile(join(projectFolder, 'race.env'), 'B=2\n');
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');
    burnPass.behaviour.beforeRevealingReply = async () => {
        await rm(join(projectFolder, 'race.env'));
        await symlink(outsideFile, join(projectFolder, 'race.env'));
    };

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: 'race.env',
        key: 'STRIPE_KEY',
    });

    expect(saved.isError).toBe(true);
    expect(await readFile(outsideFile, 'utf8')).toBe('A=1\n');
});

test('a failed save tells an AI tool where the private file is without asking it to copy the secret', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), `it's "a" \`b\``);

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: '.env',
        key: 'STRIPE_API_KEY',
    });

    expect(saved.text).not.toContain('Copy the secret');
});

test.each([
    ['the project folder itself', '.'],
    ['the project folder written as a full path', 'PROJECT'],
])('%s is not called outside the folders when a reply is saved to it', async (_, requestedPath) => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: requestedPath === 'PROJECT' ? projectFolder : requestedPath,
    });

    expect(saved.isError).toBe(true);
    expect(saved.text).not.toContain('outside the folders');
    expect(saved.text).toContain('is a folder');
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('the project folder itself is not called outside the folders when a secret is read from it', async () => {
    const shared = await callTool('share_secret_from_file', { path: '.' });

    expect(shared.isError).toBe(true);
    expect(shared.text).not.toContain('outside the folders');
    expect(shared.text).toContain("Can't read");
});

test('a path that can never be written is refused before the reply is opened', async () => {
    const requested = await callTool('request_secret', { label: 'Stripe API key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), 'sk_live_51Hx');

    const saved = await callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: 'a\u0000b' });
    const tooLong = await callTool('save_reply_to_file', {
        secret_request_id: secretRequestId,
        path: 'a'.repeat(400),
    });

    expect([saved.isError, tooLong.isError]).toEqual([true, true]);
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).toBeTruthy();
});

test('cancel_secret_request does not describe how a reply is opened', async () => {
    const { tools } = await client.listTools();
    const cancel = JSON.stringify(tools.find(({ name }) => name === 'cancel_secret_request')?.inputSchema);
    const save = JSON.stringify(tools.find(({ name }) => name === 'save_reply_to_file')?.inputSchema);

    expect(cancel).not.toContain('The reply can only be opened');
    expect(save).toContain('The reply can only be opened');
});

const saveReplyToEnvFile = async (reply: string) => {
    const requested = await callTool('request_secret', { label: 'Deploy key' });
    const secretRequestId = await replyTo(findLink(requested.text, 'Request link'), reply);

    return callTool('save_reply_to_file', { secret_request_id: secretRequestId, path: '.env', key: 'DEPLOY_KEY' });
};

test('a reply replaces a value that covers several lines and leaves the other keys', async () => {
    await writeFile(join(projectFolder, '.env'), 'DEPLOY_KEY="old-first\nold-second"\nAPP_NAME=shop\n');

    const saved = await saveReplyToEnvFile('new $(touch PWNED)');

    expect(saved.isError).toBe(false);
    expect(await readFile(join(projectFolder, '.env'), 'utf8')).toBe(
        "DEPLOY_KEY='new $(touch PWNED)'\nAPP_NAME=shop\n",
    );
});

test('a reply that no .env form can hold safely leaves no new .env file', async () => {
    const saved = await saveReplyToEnvFile("it's $(touch PWNED)");

    expect(saved.isError).toBe(true);
    expect(saved.text).toContain("Couldn't save the secret to .env. It's been saved to ");
    expect(await readdir(projectFolder)).toEqual([]);
});
