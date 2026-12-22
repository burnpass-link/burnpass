import { decrypt, encryptReply, importLabelKey, readRequestLink } from '@burnpass/crypto';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';

import { startFakeBurnPass, type FakeBurnPass } from './fakeBurnPass.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

let burnPass: FakeBurnPass;
let workDirectory: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
    burnPass = await startFakeBurnPass();
    workDirectory = await mkdtemp(join(tmpdir(), 'burnpass-cli-'));
    env = { BURNPASS_ORIGIN: burnPass.origin, XDG_CONFIG_HOME: join(workDirectory, 'config') };
});

afterEach(() => burnPass.stop());

const requestSecret = async (label = 'Stripe API key') => {
    const run = await runBurnPassInTest(['request', label, '--name', 'Sam from Northwind'], { env });
    const { secretRequestId, keys } = readRequestLink(run.output)!;

    return { run, secretRequestId, keys };
};

const replyTo = async (requestLink: string, reply: string) => {
    const { secretRequestId, keys } = readRequestLink(requestLink)!;
    const { publicKey, ...encrypted } = await encryptReply(reply, keys.publicKey);
    burnPass.secretRequests.get(secretRequestId)!.reply = { ...encrypted, public_key: publicKey };
};

test('a request link shows its label and requester name with the label key', async () => {
    const { run, secretRequestId, keys } = await requestSecret();
    const stored = burnPass.secretRequests.get(secretRequestId)!;
    const labelKey = await importLabelKey(keys.labelKey);

    expect(run.exitCode).toBe(0);
    await expect(decrypt({ ciphertext: stored.label_ciphertext, iv: stored.label_iv }, labelKey)).resolves.toBe(
        'Stripe API key',
    );
    await expect(
        decrypt({ ciphertext: stored.requester_name_ciphertext, iv: stored.requester_name_iv }, labelKey),
    ).resolves.toBe('Sam from Northwind');
});

test('a reply is revealed into a .env file without being printed', async () => {
    const envFile = join(workDirectory, '.env');
    await writeFile(envFile, 'APP_NAME=demo\nSTRIPE_API_KEY=old\n');
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, 'sk_test_51Hxyz');

    const revealed = await runBurnPassInTest(
        ['reveal', secretRequestId, '--save-to', envFile, '--as', 'STRIPE_API_KEY'],
        {
            env,
        },
    );

    expect(revealed.exitCode).toBe(0);
    expect(revealed.output).toBe('');
    expect(revealed.notices).not.toContain('sk_test_51Hxyz');
    expect(await readFile(envFile, 'utf8')).toBe('APP_NAME=demo\nSTRIPE_API_KEY=sk_test_51Hxyz\n');
});

test.each(['two words', "it's", 'say "hi"', 'line one\nline two', 'back\\slash', 'a#b'])(
    'a reply of %j reads back the same from the .env file',
    async (reply) => {
        const envFile = join(workDirectory, '.env');
        const { run, secretRequestId } = await requestSecret();
        await replyTo(run.output, reply);

        await runBurnPassInTest(['reveal', secretRequestId, '--save-to', envFile, '--as', 'REPLY'], { env });

        expect(parseEnv(await readFile(envFile, 'utf8')).REPLY).toBe(reply);
    },
);

test('a reply is copied to the clipboard and not printed when there is nowhere to save it', async () => {
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, 'office-guest-4417');

    const revealed = await runBurnPassInTest(['reveal', secretRequestId], { env });

    expect(revealed.copiedToClipboard).toEqual(['office-guest-4417']);
    expect(revealed.output).toBe('');
    expect(revealed.notices).toContain('Copied the secret to your clipboard.');
});

test('a reply is printed only when asked to', async () => {
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, 'office-guest-4417');

    const revealed = await runBurnPassInTest(['reveal', secretRequestId, '--print'], { env });

    expect(revealed.output).toBe('office-guest-4417');
    expect(revealed.copiedToClipboard).toEqual([]);
});

test('a reply is not revealed when there is no clipboard to copy it to', async () => {
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, 'office-guest-4417');

    const revealed = await runBurnPassInTest(['reveal', secretRequestId], { env, hasClipboard: false });

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain('--save-to');
    expect(revealed.output).toBe('');
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('a request with no reply yet stays saved for later', async () => {
    const { run, secretRequestId } = await requestSecret();

    const early = await runBurnPassInTest(['reveal', secretRequestId], { env });
    await replyTo(run.output, 'office-guest-4417');
    const later = await runBurnPassInTest(['reveal', secretRequestId], { env });

    expect(early.exitCode).toBe(1);
    expect(early.notices).toBe('No reply yet. Try again later.');
    expect(later.copiedToClipboard).toEqual(['office-guest-4417']);
});

test('a reply is not revealed when the file it would be saved to already exists', async () => {
    const existingFile = join(workDirectory, 'reply.txt');
    await writeFile(existingFile, 'keep me');
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, 'office-guest-4417');

    const revealed = await runBurnPassInTest(['reveal', secretRequestId, '--save-to', existingFile], { env });

    expect(revealed.exitCode).toBe(1);
    expect(await readFile(existingFile, 'utf8')).toBe('keep me');
    expect(burnPass.secretRequests.get(secretRequestId)?.reply).not.toBeNull();
});

test('a request is cancelled from this computer', async () => {
    const { secretRequestId } = await requestSecret();

    const cancelled = await runBurnPassInTest(['cancel', secretRequestId], { env });

    expect(cancelled.exitCode).toBe(0);
    expect(burnPass.secretRequests.has(secretRequestId)).toBe(false);
});

test('a request made elsewhere is revealed from its reply link', async () => {
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, 'office-guest-4417');
    const { replyLink } = JSON.parse(await readFile(join(workDirectory, 'config', 'burnpass', 'links.json'), 'utf8'))
        .secretRequests[secretRequestId];

    const revealed = await runBurnPassInTest(['reveal', replyLink], {
        env: { ...env, XDG_CONFIG_HOME: join(workDirectory, 'another-computer') },
    });

    expect(revealed.copiedToClipboard).toEqual(['office-guest-4417']);
});

test('a reply that cannot be read is forgotten on this computer, since it cannot be opened again', async () => {
    const { secretRequestId } = await requestSecret();
    const otherRequest = await requestSecret();
    await replyTo(otherRequest.run.output, 'office-guest-4417');
    burnPass.secretRequests.get(secretRequestId)!.reply = burnPass.secretRequests.get(
        otherRequest.secretRequestId,
    )!.reply;

    const failed = await runBurnPassInTest(['reveal', secretRequestId], { env });
    const retried = await runBurnPassInTest(['reveal', secretRequestId], { env });

    expect(failed.exitCode).toBe(1);
    expect(failed.copiedToClipboard).toEqual([]);
    expect(retried.notices).toContain('No request with that ID is saved on this computer');
});

test('a reply that cannot be saved or kept tells the person to make a new request', async () => {
    const { run, secretRequestId } = await requestSecret();
    await replyTo(run.output, `it's "a" \`b\``);
    const configFolder = join(workDirectory, 'config', 'burnpass');
    await chmod(configFolder, 0o500);

    const revealed = await runBurnPassInTest(
        ['reveal', secretRequestId, '--save-to', join(workDirectory, '.env'), '--as', 'STRIPE_API_KEY'],
        { env },
    );
    await chmod(configFolder, 0o700);

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain('new request');
});
